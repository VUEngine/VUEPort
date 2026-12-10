import { VbMachine } from '../vb-machine';
import { CliHost, CliOptions, last } from './commands';

// the host for a ROM named on the command line, rather than a fork of a running game: vbprobe in Node, and
// `VUEPort --headless` in the desktop app's hidden window. Only where the bytes come from differs between them

export const MACHINE_OPTIONS_HELP = `machine
  --elf <file>              the build's .elf, for names and source lines
  --sram <file>             Game Pak RAM to start with
  --hardware <vb|vbc|auto>  console model (default auto, from the ROM header)
  --essound                 the cartridge has ESSound: its init is answered
                            with a Game Pak interrupt, as the app does
`;

export interface RomHostOptions {
    help: string;
    usage: string; // for the error without a ROM: `vbprobe`, `VUEPort --headless`
    forkHint: string; // where --fork is to be had instead, as this host has none
    core(): Uint8Array;
    read(path: string): Uint8Array;
    write(path: string, bytes: Uint8Array): void;
}

export function romCliHost(host: RomHostOptions): CliHost {
    return {
        help: host.help,
        async open(options, positional): Promise<{ vb: VbMachine, rest: string[] }> {
            const [rom, ...rest] = positional;
            if (rom === undefined) {
                throw new Error(`This needs a ROM: ${host.usage} <command> <rom.vb> ….`);
            }
            if (last(options, 'fork') !== undefined) {
                throw new Error(`--fork is for a fork that stays: ${host.forkHint}.`);
            }
            const elf = last(options, 'elf');
            const sram = last(options, 'sram');
            const vb = await VbMachine.create({
                core: host.core(),
                rom: host.read(rom),
                elf: elf !== undefined ? host.read(elf) : undefined,
                sram: sram !== undefined ? host.read(sram) : undefined,
                hardware: hardwareOf(options),
                esSound: options.flags.has('essound'),
            });
            return { vb, rest };
        },
        read: path => host.read(path),
        write: (path, bytes) => host.write(path, bytes),
    };
}

export function hardwareOf(options: CliOptions): 'vb' | 'vbc' | 'auto' {
    const hardware = last(options, 'hardware') ?? 'auto';
    if (!['vb', 'vbc', 'auto'].includes(hardware)) {
        throw new Error('--hardware is vb, vbc or auto.');
    }
    return hardware as 'vb' | 'vbc' | 'auto';
}
