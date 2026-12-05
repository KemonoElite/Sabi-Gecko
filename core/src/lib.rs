//! Sabi Gecko's core, called from the Android app over JNI.
//!
//! Android hosts Facebook in GeckoView with uBlock Origin and a small bridge
//! extension; everything that decides something lives here. The interface
//! is one call, `command + JSON arguments → JSON reply`, see [`app::App`].

mod adblock;
pub mod app;
mod color;
mod i18n;
mod jni_api;
mod media;
mod naming;
mod scripts;
mod settings;
mod ui;
mod urls;
