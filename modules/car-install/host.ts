// SPDX-License-Identifier: MPL-2.0
import type { CarInstallNative, InstallerEvent, LogKind } from './index';
export type CodingValue = { function: string; target: string; value: string };
export type CommandResult = { stdout: string; stderr: string; exit: number | null; signal: string | null; truncated: boolean };
export type CorePackage = { source: string; version: string; sequence: number; host: number; sha256: string };
export type ActionHost = Omit<CarInstallNative, 'install' | 'update' | 'tool'> & {
  actionHostVersion?(): number;
  execute(command: string, stdin: string, source: string, limit: number, seconds: number): Promise<CommandResult>;
  /** `platform`: the head unit the release is for (cores from the original NBT's on); `execute`
   * refuses its components on another unit with the error `platform`. */
  prepareRelease(uri: string | null): Promise<{ handle: number; version: string; sequence: number; compatibility: string; sha256: string;
    size: number; launcherSize: number; keySize: number; platform?: string }>;
  releasePrepared(handle: number): void;
  nonce(): string;
  parseCoding(output: string, fields: string[]): CodingValue[];
  codingScript(values: CodingValue[], save: boolean): string;
  testApp(): { compatibility: string; size: number; keySize: number; sha256: string } | null;
  saveLog(kind: LogKind, text: string): Promise<InstallerEvent>;
  corePackage(uri: string | null): Promise<CorePackage>;
  acceptCore(uri: string, expected: string): Promise<void>;
};
export type Actions = {
  /** `platform`: the target event's (programs before the original NBT's ignore it; none: NBT Evo). */
  connected(platform?: string): Promise<void>;
  install(uri: string | null): Promise<void>;
  update(uri: string | null): Promise<void>;
  tool(name: string, text: string | null): Promise<void>;
};
export type ProgramHost = Pick<ActionHost, 'execute' | 'prepareRelease' | 'releasePrepared' | 'nonce' | 'parseCoding' | 'codingScript' | 'testApp' | 'saveLog' | 'disconnect'> & {
  /** Advertises support for `thirdParty` events in connected(); absent in older 0.7.0 builds. */
  thirdPartyEvents?: boolean;
};
/** `platforms`: the head units it installs on; absent from programs before the original NBT's
 * (NBT Evo only). */
export type Program = { host: number; platforms?: string[];
  create(host: ProgramHost, emit: (event: InstallerEvent) => void): Actions };
