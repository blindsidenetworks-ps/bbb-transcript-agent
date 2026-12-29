/*
 * This file is part of bbb-transcript-agent
 *
 * bbb-transcript-agent is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Lesser General Public License as published by
 * the Free Software Foundation, either version 3 of the License, or
 * (at your option) any later version.
 *
 * bbb-transcript-agent is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU Lesser General Public License for more details.
 *
 * You should have received a copy of the GNU Lesser General Public License
 * along with bbb-transcript-agent.  If not, see <https://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: LGPL-3.0-or-later
 */

/**
 * @package   bbb-transcript-agent
 * @copyright 2026 onwards, Blindside Networks Inc
 * @license   https://www.gnu.org/licenses/lgpl-3.0.html GNU LGPL v3 or later
 * @author    Jesus Federico (jesus [at] blindsidenetworks [dt] com)
 */

type LogLevel = 'debug' | 'info' | 'warn' | 'error';
type LogFields = Record<string, unknown>;

const ANSI = {
    reset: '\x1b[0m',
    dim: '\x1b[2m',
    gray: '\x1b[90m',
    cyan: '\x1b[36m',
    yellow: '\x1b[33m',
    red: '\x1b[31m',
    bold: '\x1b[1m',
} as const;

const LEVEL_COLOR: Record<LogLevel, string> = {
    debug: ANSI.gray,
    info: ANSI.cyan,
    warn: ANSI.yellow,
    error: ANSI.red,
};

function useColor(): boolean {
    return process.stdout.isTTY === true;
}

function c(color: string, text: string): string {
    return useColor() ? `${color}${text}${ANSI.reset}` : text;
}

function formatTime(): string {
    const d = new Date();
    const hh = String(d.getHours()).padStart(2, '0');
    const mm = String(d.getMinutes()).padStart(2, '0');
    const ss = String(d.getSeconds()).padStart(2, '0');
    const ms = String(d.getMilliseconds()).padStart(3, '0');
    return `${hh}:${mm}:${ss}.${ms}`;
}

function formatFieldValue(value: unknown): string {
    if (value === null || value === undefined) return 'null';
    if (typeof value === 'string') return value.includes(' ') ? `"${value}"` : value;
    if (typeof value === 'object') return JSON.stringify(value);
    return String(value);
}

function flattenFields(obj: Record<string, unknown>, prefix = ''): Array<[string, unknown]> {
    const entries: Array<[string, unknown]> = [];
    for (const [k, v] of Object.entries(obj)) {
        const key = prefix ? `${prefix}.${k}` : k;
        if (v && typeof v === 'object' && !Array.isArray(v)) {
            entries.push(...flattenFields(v as Record<string, unknown>, key));
        } else {
            entries.push([key, v]);
        }
    }
    return entries;
}

function prettyLine(level: LogLevel, scope: string, message: string, fields?: LogFields): string {
    const ts = c(ANSI.dim, formatTime());
    const lvl = c(LEVEL_COLOR[level], level.toUpperCase().padEnd(5));
    const sc = c(ANSI.bold, `[${scope}]`);
    let line = `${ts} ${lvl} ${sc} ${message}`;
    if (fields && Object.keys(fields).length > 0) {
        const pairs = flattenFields(fields)
            .map(([k, v]) => `${c(ANSI.dim, k + '=')}${formatFieldValue(v)}`)
            .join('  ');
        line += `  ${pairs}`;
    }
    return line;
}

const DEFAULT_SENSITIVE_KEYS = ['apikey', 'api_key', 'authorization', 'token', 'secret', 'password'];

function resolveLogLevel(): LogLevel {
    const level = (process.env.BBBTRANSCRIPT_LOG_LEVEL ?? '').trim().toLowerCase();
    if (level === 'debug') return 'debug';
    if (level === 'warn') return 'warn';
    if (level === 'error') return 'error';
    return 'info';
}

function isPrettyFormat(): boolean {
    return resolveLogLevel() === 'debug';
}

function sanitize(value: unknown, key: string | null, sensitiveKeys: Set<string>): unknown {
    if (key && sensitiveKeys.has(key.toLowerCase())) return '[REDACTED]';
    if (Array.isArray(value)) return value.map((item) => sanitize(item, null, sensitiveKeys));
    if (value && typeof value === 'object') {
        const result: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            result[k] = sanitize(v, k, sensitiveKeys);
        }
        return result;
    }
    return value;
}

export class Logger {
    private scope: string;
    private level: LogLevel;
    private pretty: boolean;
    private sensitiveKeys: Set<string>;

    constructor(scope: string) {
        this.scope = scope;
        this.level = resolveLogLevel();
        this.pretty = isPrettyFormat();
        this.sensitiveKeys = new Set(DEFAULT_SENSITIVE_KEYS);
    }

    private shouldLog(level: LogLevel): boolean {
        const order: LogLevel[] = ['debug', 'info', 'warn', 'error'];
        return order.indexOf(level) >= order.indexOf(this.level);
    }

    private write(level: LogLevel, message: string, fields?: LogFields): void {
        if (!this.shouldLog(level)) return;

        const sanitizedFields = fields && Object.keys(fields).length > 0
            ? sanitize(fields, null, this.sensitiveKeys) as LogFields
            : undefined;

        if (this.pretty) {
            const line = prettyLine(level, this.scope, message, sanitizedFields);
            level === 'error' ? console.error(line) : level === 'warn' ? console.warn(line) : console.log(line);
            return;
        }

        const payload: Record<string, unknown> = { ts: new Date().toISOString(), level, scope: this.scope, message };
        if (sanitizedFields) payload.fields = sanitizedFields;
        const line = JSON.stringify(payload);
        level === 'error' ? console.error(line) : level === 'warn' ? console.warn(line) : console.log(line);
    }

    debug(message: string, fields?: LogFields): void { this.write('debug', message, fields); }
    info(message: string, fields?: LogFields): void { this.write('info', message, fields); }
    warn(message: string, fields?: LogFields): void { this.write('warn', message, fields); }
    error(message: string, fields?: LogFields): void { this.write('error', message, fields); }
}
