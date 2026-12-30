#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod projects;

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![projects::read_projects, projects::write_projects])
        .plugin(tauri_plugin_window_state::Builder::default()
            .with_state_flags(tauri_plugin_window_state::StateFlags::SIZE | tauri_plugin_window_state::StateFlags::POSITION)
            .build())
        .run(tauri::generate_context!())
        .expect("error running TutorPoint");
}
