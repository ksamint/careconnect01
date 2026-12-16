//! Demo directory: one org of each kind, departments (科室), projects from
//! templates, care teams and staff accounts. Names are invented. Loaded only by
//! `careconnect-api seed-demo` or tests, never on start-up.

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
        id: "org_renhe",
        kind: "hospital",
        name: "仁和医院",
        code: "RH",
        city: "上海",
        templates: &["dental", "general", "oncology_epro"],
    },
    DemoOrg {
        id: "org_sqzx",
        kind: "clinic",
        name: "滨江社区卫生服务中心",
        code: "BJ",
        city: "上海",
        templates: &["general", "dental"],
    },
    DemoOrg {
        id: "org_mingde",
        kind: "school",
        name: "明德实验学校",
        code: "MD",
        city: "上海",
        templates: &["school_health", "dental"],
    },
    DemoOrg {
        id: "org_fanna",
        kind: "company",
        name: "凡纳科技",
        code: "FN",
        city: "上海",
        templates: &["workplace_health"],
    },
];

// (id, org, name, code)
const DEPARTMENTS: &[(&str, &str, &str, &str)] = &[
    ("dep_rh_kq", "org_renhe", "口腔科", "KQ"),
    ("dep_rh_qk", "org_renhe", "全科医学科", "QK"),
    ("dep_rh_zl", "org_renhe", "肿瘤科", "ZL"),
    ("dep_bj_qk", "org_sqzx", "全科门诊", "QK"),
    ("dep_bj_kq", "org_sqzx", "口腔门诊", "KQ"),
    ("dep_md_xy", "org_mingde", "校医室", "XY"),
    ("dep_fn_zy", "org_fanna", "职业健康室", "ZY"),
];

// (id, org, department, template, name)
const PROJECTS: &[(&str, &str, &str, &str, &str)] = &[
    (
        "prj_rh_dental",
        "org_renhe",
        "dep_rh_kq",
        "dental",
        "口腔健康管理",
    ),
    (
        "prj_rh_gp",
        "org_renhe",
        "dep_rh_qk",
        "general",
        "家庭医生签约",
    ),
    (
        "prj_rh_epro",
        "org_renhe",
        "dep_rh_zl",
        "oncology_epro",
        "化疗随访 C-194",
    ),
    ("prj_bj_gp", "org_sqzx", "dep_bj_qk", "general", "慢病随访"),
    (
        "prj_bj_dental",
        "org_sqzx",
        "dep_bj_kq",
        "dental",
        "儿童口腔窝沟封闭",
    ),
    (
        "prj_md_health",
        "org_mingde",
        "dep_md_xy",
        "school_health",
        "学生健康档案",
    ),
    (
        "prj_md_dental",
        "org_mingde",
        "dep_md_xy",
        "dental",
        "学生口腔筛查",
    ),
    (
        "prj_fn_health",
        "org_fanna",
        "dep_fn_zy",
        "workplace_health",
        "员工健康管理",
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
        "pr_lin",
        "org_renhe",
        "dep_rh_kq",
        "林知远",
        "主治医师",
        "儿童口腔、牙周",
        Some("dev:doctor_lin"),
    ),
    (
        "pr_wu",
        "org_renhe",
        "dep_rh_kq",
        "吴清",
        "主管技师",
        "洁治与刷牙指导",
        None,
    ),
    (
        "pr_he",
        "org_renhe",
        "dep_rh_qk",
        "何蔚",
        "副主任医师",
        "全科医学、高血压",
        None,
    ),
    (
        "pr_zhou",
        "org_renhe",
        "dep_rh_zl",
        "周岚",
        "主任医师",
        "肿瘤内科",
        None,
    ),
    (
        "pr_xu",
        "org_renhe",
        "dep_rh_zl",
        "许宁",
        "主管护师",
        "化疗随访",
        Some("dev:nurse_xu"),
    ),
    (
        "pr_song",
        "org_sqzx",
        "dep_bj_qk",
        "宋悦",
        "主治医师",
        "儿科、儿保",
        None,
    ),
    (
        "pr_gao",
        "org_sqzx",
        "dep_bj_kq",
        "高原",
        "医师",
        "儿童口腔",
        None,
    ),
    (
        "pr_tang",
        "org_mingde",
        "dep_md_xy",
        "唐敏",
        "校医",
        "学生健康",
        Some("dev:nurse_tang"),
    ),
    (
        "pr_qin",
        "org_fanna",
        "dep_fn_zy",
        "秦朗",
        "职业健康医师",
        "职业健康",
        None,
    ),
];

// (project, practitioner, role)
const CARE_TEAMS: &[(&str, &str, &str)] = &[
    ("prj_rh_dental", "pr_lin", "doctor"),
    ("prj_rh_dental", "pr_wu", "hygienist"),
    ("prj_rh_gp", "pr_he", "doctor"),
    ("prj_rh_epro", "pr_zhou", "doctor"),
    ("prj_rh_epro", "pr_xu", "nurse"),
    ("prj_bj_gp", "pr_song", "doctor"),
    ("prj_bj_dental", "pr_gao", "doctor"),
    ("prj_md_health", "pr_tang", "nurse"),
    ("prj_md_dental", "pr_tang", "coordinator"),
    ("prj_md_dental", "pr_gao", "doctor"),
    ("prj_fn_health", "pr_qin", "doctor"),
];

// (login key, display name, scope kind, scope id, role)
const STAFF: &[(&str, &str, &str, &str, &str)] = &[
    (
        "dev:admin_renhe",
        "仁和医院管理员",
        "org",
        "org_renhe",
        "org_admin",
    ),
    (
        "dev:doctor_lin",
        "林知远",
        "project",
        "prj_rh_dental",
        "staff",
    ),
    (
        "dev:pa_dental",
        "口腔科项目管理员",
        "project",
        "prj_rh_dental",
        "project_admin",
    ),
    (
        "dev:nurse_tang",
        "唐敏",
        "project",
        "prj_md_health",
        "staff",
    ),
    ("dev:nurse_xu", "许宁", "project", "prj_rh_epro", "staff"),
    (
        "dev:research_c194",
        "C-194 研究统计员",
        "project",
        "prj_rh_epro",
        "researcher",
    ),
    (
        "dev:admin_mingde",
        "明德学校管理员",
        "org",
        "org_mingde",
        "org_admin",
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
