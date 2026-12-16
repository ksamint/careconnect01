//! CareConnect API.
//!
//! Orgs (hospital, clinic, school, company) enable project templates; each
//! project is one template run by one department (科室) with a care team.
//! Staff share an invitation (QR poster or chat card); the invited person
//! completes their profile and intake; an org or project admin approves, and
//! the patient record (建档) is created. The home view always starts from the
//! signed-in person's own health status, then their care teams.

pub mod catalog;
pub mod core;
pub mod db;
pub mod error;
pub mod http;
pub mod model;
pub mod seed;
