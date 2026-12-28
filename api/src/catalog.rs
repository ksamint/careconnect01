//! Read-only catalogs compiled into the binary: project templates and vital ranges.
//! The JSON files are shared with the TypeScript clients, so the server and the
//! mini-program agree on codes, intake fields and target ranges.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::OnceLock;

const TEMPLATES_JSON: &str = include_str!("../../ontology/templates.json");
const HEALTH_JSON: &str = include_str!("../../portal/ontology/health.json");

pub type I18n = BTreeMap<String, String>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OptionDef {
    pub value: String,
    pub label: I18n,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FieldDef {
    pub key: String,
    pub label: I18n,
    pub kind: String,
    pub required: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<OptionDef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Template {
    pub code: String,
    pub names: I18n,
    pub care_line: String,
    pub org_kinds: Vec<String>,
    pub department_hint: I18n,
    pub staff_roles: Vec<String>,
    pub intake: Vec<FieldDef>,
    /// Shown before sign-up, e.g. where to get urgent help (mental health templates).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub notice: I18n,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrgKind {
    pub id: String,
    pub names: I18n,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Templates {
    pub version: String,
    pub org_kinds: Vec<OrgKind>,
    pub profile_fields: Vec<FieldDef>,
    pub templates: Vec<Template>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Vital {
    pub code: String,
    pub name: String,
    pub unit: String,
    pub low: Option<f64>,
    pub high: Option<f64>,
    pub min: f64,
    pub max: f64,
    pub decimals: u32,
}

pub fn templates() -> &'static Templates {
    static T: OnceLock<Templates> = OnceLock::new();
    T.get_or_init(|| serde_json::from_str(TEMPLATES_JSON).expect("ontology/templates.json"))
}

pub fn template(code: &str) -> Option<&'static Template> {
    templates().templates.iter().find(|t| t.code == code)
}

pub fn vitals() -> &'static [Vital] {
    static V: OnceLock<Vec<Vital>> = OnceLock::new();
    V.get_or_init(|| {
        let doc: Value = serde_json::from_str(HEALTH_JSON).expect("portal/ontology/health.json");
        let domains = doc["registry"]["domains"].as_array().expect("domains");
        let vital = domains
            .iter()
            .find(|d| d["id"] == "vital")
            .expect("vital domain");
        vital["codes"]
            .as_array()
            .expect("vital codes")
            .iter()
            .map(|c| {
                let a = &c["attrs"];
                Vital {
                    code: c["id"].as_str().unwrap_or_default().to_string(),
                    name: c["names"]["zh"].as_str().unwrap_or_default().to_string(),
                    unit: a["unit"].as_str().unwrap_or_default().to_string(),
                    low: a["low"].as_f64(),
                    high: a["high"].as_f64(),
                    min: a["min"].as_f64().unwrap_or(f64::MIN),
                    max: a["max"].as_f64().unwrap_or(f64::MAX),
                    decimals: a["decimals"].as_u64().unwrap_or(0) as u32,
                }
            })
            .collect()
    })
}

pub fn vital(code: &str) -> Option<&'static Vital> {
    vitals().iter().find(|v| v.code == code)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalogs_parse_and_agree() {
        let t = templates();
        let kinds: Vec<&str> = t.org_kinds.iter().map(|k| k.id.as_str()).collect();
        assert_eq!(kinds, ["hospital", "clinic", "school", "company"]);
        for tpl in &t.templates {
            assert!(!tpl.org_kinds.is_empty(), "{} has org kinds", tpl.code);
            for k in &tpl.org_kinds {
                assert!(kinds.contains(&k.as_str()), "{} kind {k}", tpl.code);
            }
            assert!(
                [
                    "dental",
                    "general",
                    "oncology_epro",
                    "ivf",
                    "tcm",
                    "mental",
                    "neuro"
                ]
                .contains(&tpl.care_line.as_str())
            );
        }
        assert!(
            template("dental")
                .unwrap()
                .org_kinds
                .contains(&"hospital".to_string())
        );
        for code in ["psychology", "psychiatry"] {
            let n = &template(code).unwrap().notice;
            assert!(
                n.get("zh").is_some_and(|t| t.contains("12356")),
                "{code} notice"
            );
        }
        assert!(template("tcm").unwrap().notice.is_empty());
        let bp = vital("bp_sys").unwrap();
        assert_eq!((bp.low, bp.high), (Some(90.0), Some(139.0)));
        assert!(vital("weight").unwrap().low.is_none());
    }
}
