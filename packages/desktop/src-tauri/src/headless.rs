/**
 * `VUEPort --headless <command> <rom.vb> …`: vbprobe's commands on a ROM file, run by the desktop app without a
 * window, so that downloading VUEPort is all a script, a CI pipeline or an AI agent needs. The commands are
 * vueport-core's TypeScript, so a page runs them: headless.html (packages/web/src/headless.ts), in a webview that is
 * never shown. This end reads the files the command line names and hands them over, then writes the files that come
 * back, prints the text and exits with the command's code.
 *
 * Its own small application: none of the app's settings, library, game pads, updates or open-file handling start, and
 * the main window is never made. A webview still needs what any window needs, so on Linux a display has to be there
 * (`xvfb-run` on a server).
 */

use serde_json::{Map, Value};
use std::io::Write;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{State, WebviewUrl, WebviewWindowBuilder};

// a cartridge is at most 16 MiB, but a build's .elf with its debug information can be many times that
const MAX_INPUT: u64 = 256 * 1024 * 1024;

// from starting to the page asking for its command. Generous, as a cold webview on a slow CI machine takes its time;
// the command itself then has as long as it needs, as with vbprobe
const START_TIMEOUT: Duration = Duration::from_secs(60);

struct HeadlessState {
    args: Vec<String>,
    request: Mutex<Option<Value>>,
    started: Arc<AtomicBool>,
}

// the command line after --headless, when it is there. Run in main before anything else of the application starts
pub fn requested() -> Option<Vec<String>> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let at = args.iter().position(|arg| arg == "--headless")?;
    Some(args[at + 1..].to_vec())
}

pub fn run(context: tauri::Context<tauri::Wry>, args: Vec<String>) -> ! {
    #[cfg(windows)]
    crate::probe::attach_to_console();

    #[cfg(target_os = "linux")]
    if std::env::var_os("DISPLAY").is_none() && std::env::var_os("WAYLAND_DISPLAY").is_none() {
        fail("--headless runs in a webview, which needs a display even though it shows nothing. On a server, start it with xvfb-run: xvfb-run VUEPort --headless ….");
    }

    let inputs = read_inputs(&args).unwrap_or_else(|message| fail(&message));
    let started = Arc::new(AtomicBool::new(false));
    let state = HeadlessState {
        args: args.clone(),
        request: Mutex::new(Some(serde_json::json!({ "args": args, "inputs": inputs }))),
        started: started.clone(),
    };

    thread::spawn(move || {
        thread::sleep(START_TIMEOUT);
        if !started.load(Ordering::SeqCst) {
            fail("The hidden window did not start in time, so the command never ran.");
        }
    });

    let outcome = tauri::Builder::default()
        .manage(state)
        .invoke_handler(tauri::generate_handler![headless_request, headless_finish, headless_fail])
        .setup(|app| {
            // no Dock icon and no menu bar for a program that never shows anything
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            let window = WebviewWindowBuilder::new(app, "headless", WebviewUrl::App("headless.html".into()))
                .title("VUEPort")
                .visible(false)
                .focused(false)
                .skip_taskbar(true)
                // WebKit suspends the page of a window nobody sees within a second or two, which stopped a run of a few
                // thousand frames dead. Honoured by macOS 14 and later; WebView2 and WebKitGTK keep a hidden page running
                .background_throttling(BackgroundThrottlingPolicy::Disabled);

            // the same line as every other window: WebView2 shares one browser process per data folder, also with a
            // VUEPort already running, and refuses a window that asks for a different one
            #[cfg(windows)]
            let window = window.additional_browser_args(crate::WEBVIEW2_ARGUMENTS);

            window.build()?;
            Ok(())
        })
        .run(context);

    // run only comes back without the page having answered, which ends the process itself
    match outcome {
        Ok(()) => fail("VUEPort quit before the command finished."),
        Err(error) => fail(&format!("The hidden window could not start: {error}")),
    }
}

// the files the command line names, as for --probe-cli, but without its smaller limit: here the ROM travels too
fn read_inputs(args: &[String]) -> Result<Map<String, Value>, String> {
    crate::probe::read_inputs(args, MAX_INPUT)
}

// the command line and its files, once: a page that loads again (it should not) finds nothing to run twice
#[tauri::command]
fn headless_request(state: State<'_, HeadlessState>) -> Result<Value, String> {
    state.started.store(true, Ordering::SeqCst);
    state
        .request
        .lock()
        .unwrap()
        .take()
        .ok_or_else(|| "The command was already handed over.".to_string())
}

#[tauri::command]
fn headless_finish(state: State<'_, HeadlessState>, text: String, code: i32, outputs: Map<String, Value>) {
    if let Err(message) = crate::probe::write_outputs(&state.args, &outputs) {
        fail(&message);
    }
    crate::probe::print_text(&text);
    exit(code);
}

#[tauri::command]
fn headless_fail(message: String) {
    fail(&message);
}

// as vbprobe reports a mistake: the message on stderr, and 1
fn fail(message: &str) -> ! {
    eprintln!("VUEPort: {message}");
    exit(1);
}

// straight out, as there is nothing to save; stdout is flushed by hand, as process::exit does not
fn exit(code: i32) -> ! {
    let _ = std::io::stdout().flush();
    let _ = std::io::stderr().flush();
    std::process::exit(code);
}
