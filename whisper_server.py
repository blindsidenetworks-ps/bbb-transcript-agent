#!/usr/bin/env python3
# This file is part of bbb-transcript-agent
#
# bbb-transcript-agent is free software: you can redistribute it and/or modify
# it under the terms of the GNU Lesser General Public License as published by
# the Free Software Foundation, either version 3 of the License, or
# (at your option) any later version.
#
# bbb-transcript-agent is distributed in the hope that it will be useful,
# but WITHOUT ANY WARRANTY; without even the implied warranty of
# MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
# GNU Lesser General Public License for more details.
#
# You should have received a copy of the GNU Lesser General Public License
# along with bbb-transcript-agent.  If not, see <https://www.gnu.org/licenses/>.
#
# SPDX-License-Identifier: LGPL-3.0-or-later
#
# @package   bbb-transcript-agent
# @copyright 2026 onwards, Blindside Networks Inc
# @license   https://www.gnu.org/licenses/lgpl-3.0.html GNU LGPL v3 or later
# @author    Jesus Federico (jesus [at] blindsidenetworks [dt] com)
"""
Minimal Whisper HTTP server for bbb-transcript-agent.

Accepts:  POST /  with multipart/form-data field 'file' (WAV audio)
Returns:  {"text": "..."}

Loaded model is kept in memory; starts once at launch.
Listens on WHISPER_SERVER_PORT (default: 9000).
Model dir: WHISPER_MODEL_DIR  (default: /var/bigbluebutton/whisper-models)
Model:     WHISPER_MODEL      (default: base)
"""

import cgi
import json
import logging
import os
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s %(levelname)s %(message)s',
    stream=sys.stdout,
)
log = logging.getLogger('whisper-server')

PORT       = int(os.environ.get('WHISPER_SERVER_PORT', 9000))
MODEL_NAME = os.environ.get('WHISPER_MODEL', 'base')
MODEL_DIR  = os.environ.get('WHISPER_MODEL_DIR', '/var/bigbluebutton/whisper-models')
DEFAULT_LANG = os.environ.get('WHISPER_LANGUAGE', 'en')

log.info('Loading Whisper model "%s" from %s ...', MODEL_NAME, MODEL_DIR)
import whisper  # noqa: E402  (import after logging setup)
_model = whisper.load_model(MODEL_NAME, download_root=MODEL_DIR)
_lock = threading.Lock()
log.info('Model loaded.')


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):  # silence per-request access log
        pass

    def do_GET(self):
        if self.path in ('/', '/health'):
            self._json(200, {'status': 'ok', 'model': MODEL_NAME})
        else:
            self._json(404, {'error': 'not found'})

    def do_POST(self):
        content_type = self.headers.get('Content-Type', '')
        try:
            fs = cgi.FieldStorage(
                fp=self.rfile,
                headers=self.headers,
                environ={
                    'REQUEST_METHOD': 'POST',
                    'CONTENT_TYPE': content_type,
                    'CONTENT_LENGTH': self.headers.get('Content-Length', ''),
                },
            )
            if 'file' not in fs:
                self._json(400, {'error': 'missing field: file'})
                return

            audio_bytes = fs['file'].file.read()
        except Exception as exc:
            log.exception('Failed to parse request')
            self._json(400, {'error': str(exc)})
            return

        try:
            with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as tmp:
                tmp.write(audio_bytes)
                tmp_path = tmp.name

            lang = DEFAULT_LANG
            if 'language' in fs and fs['language'].value:
                lang = fs['language'].value

            with _lock:
                result = _model.transcribe(tmp_path, fp16=False, language=lang)

            text = result.get('text', '').strip()
            log.info('Transcribed %d bytes → %d chars', len(audio_bytes), len(text))
            self._json(200, {'text': text})
        except BrokenPipeError:
            log.warning('Client disconnected before response was sent (%d bytes input)', len(audio_bytes))
        except Exception as exc:
            log.exception('Transcription failed')
            try:
                self._json(500, {'error': str(exc)})
            except BrokenPipeError:
                log.warning('Client disconnected during error response')
        finally:
            try:
                os.unlink(tmp_path)
            except Exception:
                pass

    def _json(self, status: int, body: dict):
        payload = json.dumps(body).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


if __name__ == '__main__':
    server = ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
    log.info('Whisper HTTP server listening on http://127.0.0.1:%d', PORT)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        log.info('Shutting down.')
        server.shutdown()
