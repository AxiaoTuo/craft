use serde::{Deserialize, Serialize};
use std::{path::Path, process::{Command, Stdio}, time::{Duration, Instant}};

pub const VALIDATOR: &str="90_System/scripts/validate_kb.py";

#[derive(Clone,Debug,Hash,PartialEq,Eq,Deserialize,Serialize)]
pub struct Issue {
    pub severity:String,
    pub code:String,
    pub path:Option<String>,
    pub message:String,
}

#[derive(Clone,Default,PartialEq,Serialize)]
#[serde(rename_all="camelCase")]
pub struct Health {
    pub ok:bool,
    pub error_count:usize,
    pub warning_count:usize,
    pub issues:Vec<Issue>,
    pub ran_at:i64,
    pub duration_ms:u64,
    pub validator_available:bool,
    pub reason:Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all="camelCase")]
struct Report {
    schema_version:u32,
    ok:bool,
    counts:Counts,
    issues:Vec<Issue>,
}
#[derive(Deserialize)]
struct Counts {errors:usize,warnings:usize}

pub fn run(root:&Path,path:&str,override_python:Option<&str>,check:bool)->Health {
    let start=Instant::now();
    let result=run_inner(root,path,override_python,check);
    let time=chrono::Utc::now().timestamp_millis();
    match result {
        Ok(report)=>Health{ok:report.ok,error_count:report.counts.errors,warning_count:report.counts.warnings,issues:report.issues,ran_at:time,duration_ms:start.elapsed().as_millis() as u64,validator_available:true,reason:None},
        Err(error)=>Health{ran_at:time,duration_ms:start.elapsed().as_millis() as u64,reason:Some(error),..Health::default()},
    }
}

fn extract_md_path(message: &str) -> Option<String> {
    for zone in super::index::ZONES {
        let prefix = format!("{zone}/");
        for (start, _) in message.match_indices(&prefix) {
            let tail = &message[start..];
            for (rel_end, _) in tail.match_indices(".md") {
                let end = rel_end + 3;
                let next = tail[end..].chars().next();
                if next.is_none_or(|c| {
                    c.is_whitespace() || matches!(c, ':' | ',' | '\'' | '"' | ')' | ']')
                }) {
                    let candidate = &tail[..end];
                    if !candidate.contains(['\n', '\r', '"']) {
                        return Some(candidate.to_string());
                    }
                }
            }
        }
    }

    message
        .split(|c: char| c.is_whitespace() || c == ',' || c == '\'')
        .map(|tok| tok.trim_end_matches(':'))
        .find(|tok| tok.ends_with(".md") && !tok.is_empty())
        .map(str::to_owned)
}

fn parse_text_report(stdout: &str, exit_code: Option<i32>) -> Result<Report, String> {
    if !stdout.contains("Summary (") {
        return Err("校验脚本未返回 JSON 或标准摘要输出".into());
    }
    let mut errors = 0usize;
    let mut warnings = 0usize;
    let mut issues = Vec::new();

    for raw_line in stdout.lines() {
        let (severity, rest) = if let Some(rest) = raw_line.strip_prefix("[ERROR]") {
            errors += 1;
            ("error", rest.trim())
        } else if let Some(rest) = raw_line.strip_prefix("[WARN]") {
            warnings += 1;
            ("warning", rest.trim())
        } else {
            continue;
        };

        let (code, message) = rest
            .strip_prefix('[')
            .and_then(|s| s.split_once("] "))
            .map(|(c, m)| (c.trim().to_string(), m.trim().to_string()))
            .unwrap_or_else(|| ("CHECK".to_string(), rest.to_string()));

        let path = extract_md_path(&message);

        issues.push(Issue {
            severity: severity.to_string(),
            code,
            path,
            message,
        });
    }

    if exit_code != Some(if errors == 0 { 0 } else { 1 }) {
        return Err("校验器契约或退出码不匹配".into());
    }

    Ok(Report {
        schema_version: 1,
        ok: errors == 0,
        counts: Counts { errors, warnings },
        issues,
    })
}

fn run_inner(root:&Path,path:&str,override_python:Option<&str>,check:bool)->Result<Report,String> {
    let script=super::index::confined(root,VALIDATOR).map_err(|_|"未找到库中的校验脚本".to_string())?;
    let python = override_python.unwrap_or("python3");
    let mut command=Command::new(python);
    command.arg(&script).arg("--json").current_dir(root).env("PATH",path);
    if check {command.arg("--check");}
    let output=output_timeout(command,Duration::from_secs(12)).map_err(|error| format!("校验器无法运行：{error}"))?;
    if let Ok(report) = serde_json::from_slice::<Report>(&output.stdout) {
        if report.schema_version!=1 || output.status.code()!=Some(if report.ok{0}else{1}) {
            return Err("校验器契约或退出码不匹配".into());
        }
        return Ok(report);
    }

    let stderr = String::from_utf8_lossy(&output.stderr);
    if !stderr.contains("--json") {
        return Err("校验脚本未返回 JSON，请检查 --json 支持".to_string());
    }

    let mut fallback = Command::new(python);
    fallback.arg(&script).current_dir(root).env("PATH", path);
    if check {
        fallback.arg("--check");
    }
    let text_out = output_timeout(fallback, Duration::from_secs(12))
        .map_err(|error| format!("校验器无法运行：{error}"))?;
    let stdout = String::from_utf8_lossy(&text_out.stdout);
    parse_text_report(&stdout, text_out.status.code())
}

pub fn output_timeout(mut command:Command,timeout:Duration)->std::io::Result<std::process::Output> {
    use std::io::Read;
    let mut child=command.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let mut stdout=child.stdout.take().expect("piped");
    let mut stderr=child.stderr.take().expect("piped");
    let out=std::thread::spawn(move || {let mut bytes=Vec::new();stdout.read_to_end(&mut bytes).map(|_|bytes)});
    let err=std::thread::spawn(move || {let mut bytes=Vec::new();stderr.read_to_end(&mut bytes).map(|_|bytes)});
    let deadline=Instant::now()+timeout;
    let status=loop {
        if let Some(status)=child.try_wait()? {break status;}
        if Instant::now()>=deadline {
            let _=child.kill();
            let _=child.wait();
            return Err(std::io::Error::new(std::io::ErrorKind::TimedOut,"子进程超时"));
        }
        std::thread::sleep(Duration::from_millis(20));
    };
    let join=|reader:std::thread::JoinHandle<std::io::Result<Vec<u8>>>|reader.join().map_err(|_|std::io::Error::other("无法读取子进程输出"))?;
    Ok(std::process::Output{status,stdout:join(out)?,stderr:join(err)?})
}
