// rust-panel/build.rs
//! Embute todos os arquivos compilados de ../frontend/dist e o ícone Windows (.ico) no executável único.

use std::env;
use std::fs;
use std::path::{Path, PathBuf};

fn collect_files(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) {
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                collect_files(root, &path, out);
            } else if path.is_file() {
                let rel = path
                    .strip_prefix(root)
                    .unwrap()
                    .to_string_lossy()
                    .replace('\\', "/");
                out.push((rel, path));
            }
        }
    }
}

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let dist_dir = manifest_dir.join("..").join("frontend").join("dist");
    println!("cargo:rerun-if-changed={}", dist_dir.display());

    #[cfg(windows)]
    {
        let ico_path = manifest_dir.join("..").join("assets").join("omni-icon.ico");
        println!("cargo:rerun-if-changed={}", ico_path.display());
        if ico_path.is_file() {
            let mut res = winres::WindowsResource::new();
            res.set_icon(ico_path.to_str().unwrap());
            res.set("ProductName", "Omni Story Studio");
            res.set("FileDescription", "Omni Story Studio — Gemini Omni Flash");
            res.set("CompanyName", "RD7 Void");
            res.set("LegalCopyright", "Copyright (c) 2026 RD7 Void — MIT License");
            let _ = res.compile();
        }
    }

    let mut files = Vec::new();
    collect_files(&dist_dir, &dist_dir, &mut files);
    files.sort_by(|a, b| a.0.cmp(&b.0));

    let out_dir = PathBuf::from(env::var("OUT_DIR").unwrap());
    let dest = out_dir.join("embedded_assets.rs");

    let mut code = String::from(
        "pub fn get_embedded_asset(path: &str) -> Option<(&'static str, &'static [u8])> {\n    match path {\n",
    );
    for (rel, abs) in &files {
        let abs_str = abs.canonicalize().unwrap_or_else(|_| abs.clone());
        let mime = if rel.ends_with(".html") {
            "text/html; charset=utf-8"
        } else if rel.ends_with(".js") {
            "application/javascript; charset=utf-8"
        } else if rel.ends_with(".css") {
            "text/css; charset=utf-8"
        } else if rel.ends_with(".svg") {
            "image/svg+xml"
        } else if rel.ends_with(".png") {
            "image/png"
        } else if rel.ends_with(".jpg") || rel.ends_with(".jpeg") {
            "image/jpeg"
        } else if rel.ends_with(".ico") {
            "image/x-icon"
        } else if rel.ends_with(".json") {
            "application/json"
        } else {
            "application/octet-stream"
        };
        code.push_str(&format!(
            "        {:?} => Some(({:?}, include_bytes!({:?}))),\n",
            rel,
            mime,
            abs_str.to_string_lossy()
        ));
    }
    code.push_str("        _ => None,\n    }\n}\n");
    fs::write(dest, code).unwrap();
}
