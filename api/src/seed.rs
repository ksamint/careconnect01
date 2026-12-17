//! Demo directory for review: 朝阳医院本院 (IVF), 朝阳医院常营院区 (oncology
//! ePRO, study C-194) and 冠美口腔 (dental), with departments (科室), projects
//! from templates, care teams and staff accounts. The organisation names are the
//! ones the deployment is being prepared for; every doctor, nurse and patient name
//! is invented. Loaded only by `careconnect-api seed-demo` or tests, never on start-up.

use crate::core::Core;
use crate::error::ApiResult;
use rusqlite::params;

pub struct DemoOrg {
    pub id: &'static str,
    pub kind: &'static str,
    pub name: &'static str,
    pub code: &'static str,
    pub city: &'static str,
    pub templates: &'static [&'static str],
}

pub const ORGS: &[DemoOrg] = &[
    DemoOrg {
        id: "org_cy",
        kind: "hospital",
        name: "朝阳医院本院",
        code: "CY",
        city: "北京",
        templates: &["ivf"],
    },
    DemoOrg {
        id: "org_cyy",
        kind: "hospital",
        name: "朝阳医院常营院区",
        code: "CYY",
        city: "北京",
        templates: &["oncology_epro"],
    },
    DemoOrg {
        id: "org_gm",
        kind: "clinic",
        name: "冠美口腔",
        code: "GM",
        city: "北京",
        templates: &["dental"],
    },
];

// (id, org, name, code)
const DEPARTMENTS: &[(&str, &str, &str, &str)] = &[
    ("dep_cy_sz", "org_cy", "生殖医学中心", "SZ"),
    ("dep_cyy_zl", "org_cyy", "肿瘤内科", "ZL"),
    ("dep_gm_kq", "org_gm", "综合口腔", "KQ"),
    ("dep_gm_et", "org_gm", "儿童口腔", "ET"),
];

// (id, org, department, template, name)
const PROJECTS: &[(&str, &str, &str, &str, &str)] = &[
    (
        "prj_cy_ivf",
        "org_cy",
        "dep_cy_sz",
        "ivf",
        "试管婴儿全程随访",
    ),
    (
        "prj_cyy_epro",
        "org_cyy",
        "dep_cyy_zl",
        "oncology_epro",
        "化疗随访 C-194",
    ),
    (
        "prj_gm_dental",
        "org_gm",
        "dep_gm_kq",
        "dental",
        "口腔健康管理",
    ),
    (
        "prj_gm_kids",
        "org_gm",
        "dep_gm_et",
        "dental",
        "儿童口腔窝沟封闭",
    ),
];

/// (id, org, department, name, title, specialty, staff login)
type PractitionerSeed = (
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    &'static str,
    Option<&'static str>,
);

const PRACTITIONERS: &[PractitionerSeed] = &[
    (
        "pr_he",
        "org_cy",
        "dep_cy_sz",
        "何蔚",
        "副主任医师",
        "辅助生殖、促排卵",
        Some("dev:doctor_he"),
    ),
    (
        "pr_song",
        "org_cy",
        "dep_cy_sz",
        "宋悦",
        "主管护师",
        "试管婴儿随访",
        None,
    ),
    (
        "pr_tang",
        "org_cy",
        "dep_cy_sz",
        "唐敏",
        "胚胎师",
        "胚胎实验室",
        None,
    ),
    (
        "pr_zhou",
        "org_cyy",
        "dep_cyy_zl",
        "周岚",
        "主任医师",
        "肿瘤内科",
        None,
    ),
    (
        "pr_xu",
        "org_cyy",
        "dep_cyy_zl",
        "许宁",
        "主管护师",
        "化疗随访",
        Some("dev:nurse_xu"),
    ),
    (
        "pr_lin",
        "org_gm",
        "dep_gm_kq",
        "林知远",
        "主治医师",
        "牙周、修复",
        Some("dev:doctor_lin"),
    ),
    (
        "pr_wu",
        "org_gm",
        "dep_gm_kq",
        "吴清",
        "主管技师",
        "洁治与刷牙指导",
        None,
    ),
    (
        "pr_gao",
        "org_gm",
        "dep_gm_et",
        "高原",
        "医师",
        "儿童口腔",
        None,
    ),
];

// (project, practitioner, role)
const CARE_TEAMS: &[(&str, &str, &str)] = &[
    ("prj_cy_ivf", "pr_he", "doctor"),
    ("prj_cy_ivf", "pr_song", "nurse"),
    ("prj_cy_ivf", "pr_tang", "embryologist"),
    ("prj_cyy_epro", "pr_zhou", "doctor"),
    ("prj_cyy_epro", "pr_xu", "nurse"),
    ("prj_gm_dental", "pr_lin", "doctor"),
    ("prj_gm_dental", "pr_wu", "hygienist"),
    ("prj_gm_kids", "pr_gao", "doctor"),
];

// (login key, display name, scope kind, scope id, role)
const STAFF: &[(&str, &str, &str, &str, &str)] = &[
    ("dev:admin_cy", "本院管理员", "org", "org_cy", "org_admin"),
    (
        "dev:admin_cyy",
        "常营院区管理员",
        "org",
        "org_cyy",
        "org_admin",
    ),
    (
        "dev:admin_gm",
        "冠美口腔管理员",
        "org",
        "org_gm",
        "org_admin",
    ),
    ("dev:doctor_he", "何蔚", "project", "prj_cy_ivf", "staff"),
    ("dev:nurse_xu", "许宁", "project", "prj_cyy_epro", "staff"),
    (
        "dev:research_c194",
        "C-194 研究统计员",
        "project",
        "prj_cyy_epro",
        "researcher",
    ),
    (
        "dev:doctor_lin",
        "林知远",
        "project",
        "prj_gm_dental",
        "staff",
    ),
    (
        "dev:pa_dental",
        "口腔项目管理员",
        "project",
        "prj_gm_dental",
        "project_admin",
    ),
];

fn account_for(core: &Core, login: &str, name: &str) -> ApiResult<String> {
    let id = format!("acc_{}", login.trim_start_matches("dev:"));
    let now = core.stamp();
    core.conn.execute(
        "INSERT OR IGNORE INTO accounts (id, login_key, display_name, created_at) VALUES (?1,?2,?3,?4)",
        params![id, login, name, now],
    )?;
    core.conn.execute(
        "INSERT OR IGNORE INTO persons (id, account_id, relation, name, created_at) VALUES (?1,?2,'self',?3,?4)",
        params![format!("per_{}", login.trim_start_matches("dev:")), id, name, now],
    )?;
    Ok(id)
}

pub fn seed_demo(core: &Core) -> ApiResult<()> {
    let tx = core.conn.unchecked_transaction()?;
    let now = core.stamp();
    for o in ORGS {
        core.conn.execute(
            "INSERT OR IGNORE INTO orgs (id, kind, name, short_code, city, created_at) VALUES (?1,?2,?3,?4,?5,?6)",
            params![o.id, o.kind, o.name, o.code, o.city, now],
        )?;
        for t in o.templates {
            core.conn.execute(
                "INSERT OR IGNORE INTO org_templates (org_id, template_code) VALUES (?1,?2)",
                params![o.id, t],
            )?;
        }
    }
    for (id, org, name, code) in DEPARTMENTS {
        core.conn.execute(
            "INSERT OR IGNORE INTO departments (id, org_id, name, short_code) VALUES (?1,?2,?3,?4)",
            params![id, org, name, code],
        )?;
    }
    for (id, org, dep, tpl, name) in PROJECTS {
        core.conn.execute(
            "INSERT OR IGNORE INTO projects (id, org_id, department_id, template_code, name, created_at) VALUES (?1,?2,?3,?4,?5,?6)",
            params![id, org, dep, tpl, name, now],
        )?;
    }
    for (id, org, dep, name, title, spec, login) in PRACTITIONERS {
        let account = match login {
            Some(l) => Some(account_for(core, l, name)?),
            None => None,
        };
        core.conn.execute(
            "INSERT OR IGNORE INTO practitioners (id, org_id, department_id, account_id, name, title, specialty, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
            params![id, org, dep, account, name, title, spec, now],
        )?;
    }
    for (project, pr, role) in CARE_TEAMS {
        core.conn.execute(
            "INSERT OR IGNORE INTO project_practitioners (project_id, practitioner_id, role) VALUES (?1,?2,?3)",
            params![project, pr, role],
        )?;
    }
    for (login, name, kind, scope, role) in STAFF {
        let account = account_for(core, login, name)?;
        core.grant("seed", &account, kind, scope, role)?;
    }
    tx.commit()?;
    Ok(())
}
