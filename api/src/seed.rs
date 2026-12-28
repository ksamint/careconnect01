//! Demo directory for review: 朝阳医院本院 (IVF, 中医, 心理, 神经内科, 精神), 朝阳医院常营院区 (oncology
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
        templates: &["ivf", "tcm", "psychology", "neurology", "psychiatry"],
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
    ("dep_cy_zy", "org_cy", "中医科", "ZY"),
    ("dep_cy_xl", "org_cy", "心理科", "XL"),
    ("dep_cy_sj", "org_cy", "神经内科", "SJ"),
    ("dep_cy_js", "org_cy", "精神心理科", "JS"),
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
    ("prj_cy_tcm", "org_cy", "dep_cy_zy", "tcm", "中医体质调理"),
    (
        "prj_cy_psy",
        "org_cy",
        "dep_cy_xl",
        "psychology",
        "心理咨询门诊",
    ),
    (
        "prj_cy_neuro",
        "org_cy",
        "dep_cy_sj",
        "neurology",
        "神经内科慢病随访",
    ),
    (
        "prj_cy_psych",
        "org_cy",
        "dep_cy_js",
        "psychiatry",
        "精神科门诊随访",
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
        "pr_meng",
        "org_cy",
        "dep_cy_zy",
        "孟清和",
        "主任医师",
        "中医内科、针灸",
        None,
    ),
    (
        "pr_ye",
        "org_cy",
        "dep_cy_xl",
        "叶舒",
        "心理治疗师",
        "认知行为治疗、青少年心理",
        None,
    ),
    (
        "pr_shao",
        "org_cy",
        "dep_cy_sj",
        "邵启明",
        "副主任医师",
        "脑血管病、头痛",
        None,
    ),
    (
        "pr_bai",
        "org_cy",
        "dep_cy_sj",
        "白露",
        "主管护师",
        "卒中康复随访",
        None,
    ),
    (
        "pr_cheng",
        "org_cy",
        "dep_cy_js",
        "程安",
        "主治医师",
        "抑郁、焦虑障碍",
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
    ("prj_cy_tcm", "pr_meng", "doctor"),
    ("prj_cy_psy", "pr_ye", "counsellor"),
    ("prj_cy_neuro", "pr_shao", "doctor"),
    ("prj_cy_neuro", "pr_bai", "nurse"),
    ("prj_cy_psych", "pr_cheng", "doctor"),
    ("prj_cy_psych", "pr_ye", "counsellor"),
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

// ---- 科室工作台 demo (综合口腔 of 冠美口腔) ------------------------------------

/// (key, name, sex, birth date, phone, channel, recall consent)
const CLINIC_PATIENTS: &[(&str, &str, &str, &str, &str, &str, bool)] = &[
    (
        "p01",
        "陈安然",
        "female",
        "1988-04-12",
        "13800000101",
        "referral",
        true,
    ),
    (
        "p02",
        "李子墨",
        "male",
        "1979-09-03",
        "13800000102",
        "dianping",
        true,
    ),
    (
        "p03",
        "王思雨",
        "female",
        "1993-01-27",
        "13800000103",
        "xiaohongshu",
        true,
    ),
    (
        "p04",
        "赵一鸣",
        "male",
        "1985-06-18",
        "13800000104",
        "wechat_channels",
        false,
    ),
    (
        "p05",
        "孙晓晴",
        "female",
        "1990-11-05",
        "13800000105",
        "referral",
        true,
    ),
    (
        "p06",
        "周致远",
        "male",
        "1972-03-22",
        "13800000106",
        "card",
        true,
    ),
    (
        "p07",
        "吴可欣",
        "female",
        "1998-08-14",
        "13800000107",
        "douyin",
        false,
    ),
    (
        "p08",
        "郑浩然",
        "male",
        "1981-12-30",
        "13800000108",
        "dianping",
        true,
    ),
    (
        "p09",
        "冯静怡",
        "female",
        "1976-05-09",
        "13800000109",
        "qr",
        true,
    ),
    (
        "p10",
        "何明轩",
        "male",
        "2001-02-16",
        "13800000110",
        "xiaohongshu",
        false,
    ),
];

/// (patient, days from today, local start, chair, minutes, kind, status, source)
type ApptSeed = (
    &'static str,
    i64,
    &'static str,
    &'static str,
    i64,
    &'static str,
    &'static str,
    &'static str,
);

const CLINIC_APPTS: &[ApptSeed] = &[
    // cleanings more than six months ago: recall due
    ("p01", -205, "10:00", "椅位 1", 60, "洁牙", "done", "staff"),
    ("p02", -196, "14:00", "椅位 2", 60, "洁牙", "done", "staff"),
    ("p03", -188, "09:30", "椅位 3", 60, "洁牙", "done", "staff"),
    ("p04", -230, "15:00", "椅位 1", 60, "洁牙", "done", "staff"),
    ("p05", -183, "11:00", "椅位 2", 60, "洁牙", "done", "staff"),
    ("p08", -260, "10:30", "椅位 4", 60, "洁牙", "done", "staff"),
    // periodontal reviews about three months ago
    (
        "p06",
        -98,
        "14:30",
        "椅位 3",
        30,
        "牙周复查",
        "done",
        "staff",
    ),
    (
        "p09",
        -104,
        "09:00",
        "椅位 1",
        30,
        "牙周复查",
        "done",
        "staff",
    ),
    (
        "p10",
        -95,
        "16:00",
        "椅位 2",
        30,
        "牙周复查",
        "done",
        "staff",
    ),
    // recent visits
    ("p07", -40, "10:00", "椅位 1", 60, "洁牙", "done", "staff"),
    ("p03", -20, "14:00", "椅位 4", 45, "补牙", "done", "staff"),
    // the past week
    ("p01", -6, "10:00", "椅位 2", 30, "复查", "done", "staff"),
    ("p05", -6, "14:00", "椅位 1", 45, "补牙", "done", "staff"),
    ("p08", -6, "15:00", "椅位 3", 30, "咨询", "done", "staff"),
    ("p02", -5, "09:30", "椅位 1", 30, "复查", "done", "staff"),
    ("p04", -5, "11:00", "椅位 2", 60, "补牙", "no_show", "staff"),
    (
        "p06",
        -4,
        "09:00",
        "椅位 3",
        90,
        "根管治疗",
        "done",
        "staff",
    ),
    ("p09", -4, "10:30", "椅位 1", 30, "咨询", "done", "staff"),
    ("p03", -4, "14:00", "椅位 2", 30, "复查", "done", "staff"),
    ("p10", -4, "15:00", "椅位 4", 30, "咨询", "done", "staff"),
    (
        "p01",
        -3,
        "16:00",
        "椅位 1",
        30,
        "咨询",
        "cancelled",
        "staff",
    ),
    ("p07", -3, "10:00", "椅位 2", 45, "补牙", "done", "staff"),
    ("p05", -2, "09:00", "椅位 1", 30, "复查", "done", "staff"),
    ("p08", -2, "11:00", "椅位 3", 60, "补牙", "done", "staff"),
    // yesterday
    (
        "p06",
        -1,
        "09:00",
        "椅位 1",
        60,
        "根管治疗",
        "done",
        "staff",
    ),
    ("p09", -1, "10:00", "椅位 2", 60, "洁牙", "done", "staff"),
    ("p10", -1, "14:00", "椅位 3", 30, "咨询", "no_show", "staff"),
    ("p07", -1, "15:00", "椅位 1", 30, "复查", "done", "staff"),
    // today
    ("p03", 0, "09:00", "椅位 1", 60, "复查", "done", "staff"),
    (
        "p06",
        0,
        "09:30",
        "椅位 2",
        90,
        "根管治疗",
        "arrived",
        "staff",
    ),
    ("p07", 0, "10:30", "椅位 1", 30, "咨询", "booked", "staff"),
    ("p02", 0, "14:00", "椅位 3", 60, "补牙", "booked", "staff"),
    (
        "p09",
        0,
        "15:00",
        "椅位 2",
        30,
        "牙周复查",
        "booked",
        "staff",
    ),
    // tomorrow
    ("p08", 1, "09:00", "椅位 1", 60, "咨询", "booked", "staff"),
];

const CLINIC_RULES: &[(&str, &str, &str, i64)] = &[
    ("rr_gm_clean", "洁牙到期", "洁牙", 180),
    ("rr_gm_perio", "牙周复查到期", "牙周复查", 90),
];

/// (format, topic, body, signed, channels)
const CLINIC_CONTENT: &[(&str, &str, &str, bool, &str)] = &[
    (
        "video_script",
        "洗牙会不会让牙缝变大？",
        "【开场 0–5 秒】洗牙会不会让牙缝变大？门诊里很多人问过我。\n【讲解 5–35 秒】牙缝本来就在，只是被牙石填住了。洗掉牙石、牙龈消肿后，会感觉缝变明显，这是牙龈恢复健康的过程。\n【提醒 35–50 秒】如果持续疼痛、出血或明显不适，请及时联系我们，不要自行处理。\n【结尾 50–60 秒】我是林知远主治医师，主要做牙周、修复，每一步都给你讲清楚。",
        true,
        r#"["wechat_channels","xiaohongshu"]"#,
    ),
    (
        "article",
        "种植牙前要做哪些检查",
        "标题：种植牙前要做哪些检查\n\n一、为什么会有这个问题\n（医生补充：原因与常见误区）\n\n二、怎么做更合适\n（医生补充：日常做法与就诊时机）\n\n三、什么时候要尽快来\n出现持续疼痛、出血、肿胀，或原有情况明显加重时，请尽快预约复诊。\n\n作者：林知远主治医师（牙周、修复）",
        false,
        "[]",
    ),
];

/// (channel, impressions, inquiries) entered by hand for the current month.
const CLINIC_STATS: &[(&str, i64, i64)] = &[
    ("wechat_channels", 18_400, 46),
    ("xiaohongshu", 12_900, 38),
    ("dianping", 6_200, 29),
    ("douyin", 9_800, 17),
];

/// Invented patients, visits, recall rules, doctor content and channel figures for the
/// dental department, so the workspace has something to show. Run after `seed_demo`.
/// Patients get `demo:` logins (no sign-in path accepts them) and `GM-KQ-DEMO-` record numbers.
pub fn seed_clinic_demo(core: &Core) -> ApiResult<()> {
    use crate::clinic::{local_day, local_string, local_to_stamp};
    use time::{Duration, Time};
    const PROJECT: &str = "prj_gm_dental";
    const ADMIN: &str = "acc_admin_gm";
    let done: i64 = core.conn.query_row(
        "SELECT COUNT(*) FROM patient_records WHERE record_no LIKE 'GM-KQ-DEMO-%'",
        [],
        |r| r.get(0),
    )?;
    if done > 0 {
        return Ok(());
    }
    let tx = core.conn.unchecked_transaction()?;
    let today = local_day(core.now());
    let at = |days: i64, hhmm: &str| {
        let (h, m) = hhmm.split_once(':').unwrap_or(("9", "0"));
        let t = Time::from_hms(h.parse().unwrap_or(9), m.parse().unwrap_or(0), 0)
            .unwrap_or(Time::MIDNIGHT);
        (today + Duration::days(days)).with_time(t)
    };
    let mut invitations = std::collections::HashMap::new();
    for (i, (channel, _)) in crate::clinic::CHANNELS.iter().enumerate() {
        let id = format!("inv_gm_demo_{channel}");
        let kind = if *channel == "qr" { "qr" } else { "card" };
        let created = local_to_stamp(at(-300, "09:00"));
        core.conn.execute(
            "INSERT INTO invitations (id, token_hash, project_id, channel, created_by, practitioner_id, max_uses, uses, expires_at, revoked_at, created_at)
             VALUES (?1,?2,?3,?4,?5,'pr_lin',NULL,0,?6,?6,?6)",
            params![id, format!("demo-revoked-{i}"), PROJECT, kind, ADMIN, created],
        )?;
        core.conn.execute(
            "INSERT INTO clinic_invitation_sources (invitation_id, channel, content_id) VALUES (?1,?2,NULL)",
            params![id, channel],
        )?;
        invitations.insert(*channel, id);
    }
    for (n, (key, name, sex, birth, phone, channel, recall)) in CLINIC_PATIENTS.iter().enumerate() {
        let account = format!("acc_demo_{key}");
        let person = format!("per_demo_{key}");
        let joined = local_to_stamp(at(-280 + n as i64 * 9, "10:00"));
        core.conn.execute(
            "INSERT INTO accounts (id, login_key, display_name, created_at) VALUES (?1,?2,?3,?4)",
            params![account, format!("demo:{key}"), name, joined],
        )?;
        core.conn.execute(
            "INSERT INTO persons (id, account_id, relation, name, sex, birth_date, phone, created_at) VALUES (?1,?2,'self',?3,?4,?5,?6,?7)",
            params![person, account, name, sex, birth, phone, joined],
        )?;
        let request = format!("req_demo_{key}");
        let intake =
            serde_json::json!({ "chief_concern": "checkup", "allergies": "无" }).to_string();
        core.conn.execute(
            "INSERT INTO enrollment_requests (id, project_id, invitation_id, account_id, person_id, intake, status, decided_by, decided_at, created_at)
             VALUES (?1,?2,?3,?4,?5,?6,'approved',?7,?8,?8)",
            params![request, PROJECT, invitations[channel], account, person, intake, ADMIN, joined],
        )?;
        let record = format!("rec_demo_{key}");
        core.conn.execute(
            "INSERT INTO patient_records (id, project_id, person_id, record_no, primary_practitioner_id, request_id, intake, created_at)
             VALUES (?1,?2,?3,?4,'pr_lin',?5,?6,?7)",
            params![record, PROJECT, person, format!("GM-KQ-DEMO-{:04}", n + 1), request, intake, joined],
        )?;
        core.conn.execute(
            "INSERT INTO clinic_consents (record_id, kind, granted, at, by_account) VALUES (?1,'recall',?2,?3,?4)",
            params![record, *recall as i64, joined, account],
        )?;
    }
    for (i, (key, days, start, chair, minutes, kind, status, source)) in
        CLINIC_APPTS.iter().enumerate()
    {
        let starts = at(*days, start);
        let created = local_to_stamp(at(days - 5, "12:00"));
        let practitioner = if *kind == "洁牙" { "pr_wu" } else { "pr_lin" };
        core.conn.execute(
            "INSERT INTO clinic_appointments (id, project_id, record_id, practitioner_id, chair, starts_at, minutes, kind, status, source, created_by, created_at, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?12)",
            params![format!("apt_demo_{i:03}"), PROJECT, format!("rec_demo_{key}"), practitioner, chair, local_string(starts), minutes, kind, status, source, ADMIN, created],
        )?;
    }
    for (id, name, kind, days) in CLINIC_RULES {
        core.conn.execute(
            "INSERT INTO clinic_recall_rules (id, project_id, name, kind, interval_days, created_at) VALUES (?1,?2,?3,?4,?5,?6)",
            params![id, PROJECT, name, kind, days, local_to_stamp(at(-300, "09:00"))],
        )?;
    }
    for (i, (format, topic, body, signed, channels)) in CLINIC_CONTENT.iter().enumerate() {
        let created = local_to_stamp(at(-12 + i as i64 * 10, "18:00"));
        let signed_at = signed.then(|| local_to_stamp(at(-11, "09:00")));
        core.conn.execute(
            "INSERT INTO clinic_content (id, project_id, practitioner_id, format, topic, body, generator, status, channels, created_by, created_at, updated_at, signed_by, signed_at)
             VALUES (?1,?2,'pr_lin',?3,?4,?5,?6,?7,?8,?9,?10,?10,?11,?12)",
            params![
                format!("cnt_demo_{i}"), PROJECT, format, topic, body, crate::clinic::GENERATOR,
                if *signed { "signed" } else { "draft" }, channels, ADMIN, created,
                signed.then_some("acc_doctor_lin"), signed_at
            ],
        )?;
    }
    let month = local_string(at(0, "00:00"))[..7].to_string();
    for (channel, impressions, inquiries) in CLINIC_STATS {
        core.conn.execute(
            "INSERT INTO clinic_channel_stats (project_id, month, channel, impressions, inquiries, updated_by, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![PROJECT, month, channel, impressions, inquiries, ADMIN, core.stamp()],
        )?;
    }
    core.audit(
        "seed",
        "clinic.demo",
        "project",
        PROJECT,
        "invented patients",
    )?;
    tx.commit()?;
    Ok(())
}
