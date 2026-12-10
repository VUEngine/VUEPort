// `VUEPort --headless`: the page of the desktop app's hidden window. The shell (headless.rs) hands over the command
// line with the files it names, this runs it as vbprobe would, and hands back the text, the exit code and the files
// written; the shell prints, writes and quits. Nothing of the application is loaded: no library, no settings, no game
import { COMMANDS_HELP, runCommand } from 'vueport-core/lib/probe/cli/commands';
import { MACHINE_OPTIONS_HELP, romCliHost } from 'vueport-core/lib/probe/cli/rom-host';
import { fromBase64, toBase64 } from 'vueport-core/lib/probe/vb-bytes';
import { invoke } from './desktop-bridge';

const HELP = `VUEPort --headless — a Virtual Boy without a window, for scripts and AI agents

usage: VUEPort --headless <command> <rom.vb> [arguments] [options]

${COMMANDS_HELP}
${MACHINE_OPTIONS_HELP}
the running app
  The same commands run on the game being played: VUEPort --probe <rom.vb>
  starts it ready for tools, VUEPort --probe-cli <command> asks it.
  See PROBE.md in the VUEPort repository.
`;

interface HeadlessRequest {
    args: string[];
    inputs: Record<string, string>; // base64, by the path as named on the command line
}

async function main(): Promise<void> {
    const request = await invoke<HeadlessRequest>('headless_request');
    try {
        const core = new Uint8Array(await (await fetch(VUEPORT_WASM_URL)).arrayBuffer());
        const outputs: Record<string, string> = {};
        const host = romCliHost({
            help: HELP,
            usage: 'VUEPort --headless',
            forkHint: 'in the running app (VUEPort --probe-cli … --fork <name>)',
            core: () => core,
            read: path => {
                const bytes = request.inputs[path];
                if (bytes === undefined) {
                    throw new Error(`Cannot read ${path}; name a file that exists.`);
                }
                return fromBase64(bytes);
            },
            write: (path, bytes) => { outputs[path] = toBase64(bytes); },
        });
        const { text, code } = await runCommand(request.args, host);
        await invoke('headless_finish', { text, code, outputs });
    } catch (error) {
        await invoke('headless_fail', { message: error instanceof Error ? error.message : String(error) });
    }
}

main().catch(error => {
    // the shell is not there to tell; its watchdog notices the silence
    console.error('[headless]', error);
});
