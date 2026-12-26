//! PC Remote agent: lets paired phones see and control this Windows PC.
mod agent;
mod apps;
mod audio;
mod audioproto;
mod autostart;
mod caret;
mod client;
mod crypto;
mod dashboard;
mod desktop;
mod filexfer;
mod gamepad;
mod input;
mod js;
mod net;
#[cfg(test)]
mod parity;
mod phone;
mod picture;
mod pictures;
mod plan;
mod proc;
mod screen;
mod store;
mod tunnel;
mod update;
mod video;
mod videoenc;
mod web;
mod webcam;

fn main() {
    // Nearly everything waits; two threads keep one slow Windows call from holding up input.
    let rt = tokio::runtime::Builder::new_multi_thread().worker_threads(2).enable_all().build();
    rt.expect("tokio runtime").block_on(agent::main());
}
