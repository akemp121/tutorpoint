#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod openai;
mod projects;
mod screen_capture;

#[tauri::command]
async fn select_capture_region(
    app: tauri::AppHandle,
    project_id: Option<String>,
    disabled_monitor_ids: Vec<String>,
) -> Result<Option<projects::CaptureMetadata>, String> {
    let Some(image) = screen_capture::select_region(app.clone(), disabled_monitor_ids).await?
    else {
        return Ok(None);
    };
    projects::save_capture(
        &app,
        project_id.as_deref(),
        &image.png,
        image.width,
        image.height,
        image.region.clone(),
    )
    .map(|metadata| {
        screen_capture::remember_capture(&metadata.id, image);
        Some(metadata)
    })
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct AutomaticCapture {
    #[serde(flatten)]
    metadata: projects::CaptureMetadata,
    #[serde(skip_serializing_if = "Option::is_none")]
    flash_warning: Option<String>,
}

#[tauri::command]
async fn automatic_capture(
    app: tauri::AppHandle,
    project_id: Option<String>,
    disabled_monitor_ids: Vec<String>,
) -> Result<Option<AutomaticCapture>, String> {
    let Some(image) = screen_capture::automatic_capture(app.clone(), disabled_monitor_ids).await?
    else {
        return Ok(None);
    };
    projects::save_capture(
        &app,
        project_id.as_deref(),
        &image.png,
        image.width,
        image.height,
        image.region.clone(),
    )
    .map(|metadata| {
        let flash_warning = image.flash_warning.clone();
        screen_capture::remember_capture(&metadata.id, image);
        Some(AutomaticCapture {
            metadata,
            flash_warning,
        })
    })
}

fn main() {
    tauri::Builder::default()
        .manage(openai::Requests::default())
        .invoke_handler(tauri::generate_handler![
            openai::ai_key_status,
            openai::ai_set_key,
            openai::ai_remove_key,
            openai::open_citation,
            openai::openai_start,
            openai::openai_cancel,
            projects::read_projects,
            projects::write_projects,
            projects::read_capture,
            projects::copy_capture_to_blank,
            screen_capture::list_capture_monitors,
            screen_capture::show_visual_callout,
            screen_capture::show_visual_diagram,
            screen_capture::close_visual_callout_item,
            screen_capture::dismiss_visual_callout,
            select_capture_region,
            automatic_capture,
        ])
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::SIZE
                        | tauri_plugin_window_state::StateFlags::POSITION,
                )
                .build(),
        )
        .run(tauri::generate_context!())
        .expect("error running TutorPoint");
}
