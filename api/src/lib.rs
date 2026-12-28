//! CareConnect API.
//!
//! Orgs (hospital, clinic, school, company) enable project templates; each
//! project is one template run by one department (科室) with a care team.
//! Staff share an invitation (QR poster or chat card); the invited person
//! completes their profile and intake; an org or project admin approves, and
//! the patient record (建档) is created. The home view always starts from the
//! signed-in person's own health status, then their care teams.
//!
//! `epro` is the oncology symptom self-report (肿瘤症状记录) of the
//! `oncology_epro` template: the Rust port of the earlier JavaScript study server.
//!
//! `clinic` is the invited department's workspace (科室工作台): daily report,
//! appointments with gap filling, patient records, doctor content with compliance
//! checks, recall with consent, and growth by channel.
//!
//! `webauth` signs people in to the web portal: patients scan a QR code with the
//! mini-program and confirm; staff may also use a username and password.

pub mod catalog;
pub mod clinic;
pub mod core;
pub mod db;
pub mod epro;
pub mod error;
pub mod http;
pub mod model;
pub mod reminders;
pub mod schedule;
pub mod seed;
pub mod webauth;
