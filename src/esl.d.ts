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

// Minimal type declarations for the `modesl` npm package (no @types/modesl available).
// modesl is a maintained fork of the original node-esl FreeSWITCH ESL library.

declare module 'modesl' {
    interface EslEvent {
        getHeader(name: string): string | undefined;
        getBody(): string;
    }

    class Connection {
        constructor(
            host: string,
            port: number,
            password: string,
            readyCallback?: () => void,
        );
        on(event: string, listener: (...args: any[]) => void): this;
        once(event: string, listener: (...args: any[]) => void): this;
        emit(event: string, ...args: any[]): boolean;
        removeListener(event: string, listener: (...args: any[]) => void): this;
        subscribe(events: string[]): void;
        api(command: string, callback?: (result: EslEvent) => void): void;
        end(): void;
    }

    export { Connection, EslEvent };
}
