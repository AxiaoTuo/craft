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

fn run_inner(root:&Path,path:&str,override_python:Option<&str>,check:bool)->Result<Report,String> {
    let script=super::index::confined(root,VALIDATOR).map_err(|_|"未找到库中的校验脚本".to_string())?;
    let mut command=Command::new(override_python.unwrap_or("python3"));
    command.arg(script).arg("--json").current_dir(root).env("PATH",path);
    if check {command.arg("--check");}
    let output=output_timeout(command,Duration::from_secs(12)).map_err(|error| format!("校验器无法运行：{error}"))?;
    let report:Report=serde_json::from_slice(&output.stdout).map_err(|_|"校验脚本未返回 JSON，请检查 --json 支持".to_string())?;
    if report.schema_version!=1 || output.status.code()!=Some(if report.ok{0}else{1}) {
        return Err("校验器契约或退出码不匹配".into());
    }
    Ok(report)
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
