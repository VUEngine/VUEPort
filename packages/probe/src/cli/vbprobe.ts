import { readFileSync, writeFileSync } from 'fs';
import { readCoreWasm } from '../node';
import { VbMachine } from 'vueport-core/lib/probe/vb-machine';
import { VbSymbols } from 'vueport-core/lib/probe/vb-symbols';
import { COMMANDS_HELP, last, parseArguments, runCommand } from 'vueport-core/lib/probe/cli/commands';
import { hardwareOf, MACHINE_OPTIONS_HELP, romCliHost } from 'vueport-core/lib/probe/cli/rom-host';
import { serve, SERVE_HELP, VbProbeServer } from './vbprobe-serve';

const HELP = `vbprobe — a Virtual Boy without a UI, for scripts and AI agents

usage: vbprobe <command> <rom.vb> [arguments] [options]

${COMMANDS_HELP}
${MACHINE_OPTIONS_HELP}
${SERVE_HELP}
the running app
  The same commands run on the game being played, by the VUEPort desktop app
  itself: VUEPort --probe-cli <command>. Without the app's window, as this does:
  VUEPort --headless <command> <rom.vb>. See packages/probe/PROBE.md.
`;

// the terminal's host: the ROM named on the command line, and real files
const NODE_HOST = romCliHost({
    help: HELP,
    usage: 'vbprobe',
    forkHint: 'in vbprobe serve, or in the running app (VUEPort --probe-cli … --fork <name>)',
    core: readCoreWasm,
    read: path => readFileSync(path),
    write: (path, bytes) => writeFileSync(path, bytes),
});

// vbprobe serve <rom.vb>: files are read once, and a machine is made from them for each request that wants one
function startServer(args: string[]): Promise<number> {
    const options = parseArguments(args);
    const [, rom, ...rest] = options.positional;
    if (rom === undefined || rest.length > 0) {
        throw new Error('usage: vbprobe serve <rom.vb> [--elf …] [--sram …] [--hardware …] [--essound]');
    }
    const core = readCoreWasm();
    const romBytes = readFileSync(rom);
    const elf = last(options, 'elf');
    const symbols = elf !== undefined ? VbSymbols.fromElf(readFileSync(elf), romBytes.length) : undefined;
    const sram = last(options, 'sram');
    const sramBytes = sram !== undefined ? readFileSync(sram) : undefined;
    const hardware = hardwareOf(options);
    const esSound = options.flags.has('essound');
    return serve(new VbProbeServer({
        open: () => VbMachine.create({ core, rom: romBytes, symbols, sram: sramBytes, hardware, esSound }),
    }, HELP));
}

export async function main(args: string[]): Promise<number> {
    if (args[0] === 'serve') {
        return startServer(args);
    }
    const result = await runCommand(args, NODE_HOST);
    process.stdout.write(`${result.text}\n`);
    return result.code;
}
