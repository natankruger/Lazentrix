use serialport::{SerialPort, SerialPortInfo};
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const SERIAL_READ_SLICE: Duration = Duration::from_millis(250);
const STREAM_ACK_FAST_TIMEOUT: Duration = Duration::from_secs(5);
const STREAM_STATUS_TIMEOUT: Duration = Duration::from_secs(2);

pub struct SerialConnection {
    pub port: Option<Box<dyn SerialPort>>,
    pub connected: bool,
    pub port_name: String,
}

pub struct SerialManager {
    pub connection: Mutex<SerialConnection>,
    realtime_port: Mutex<Option<Box<dyn SerialPort>>>,
    log: Mutex<Vec<String>>,
    pub abort_streaming: AtomicBool,
    pub is_streaming: AtomicBool,
}

impl SerialManager {
    pub fn new() -> Self {
        Self {
            connection: Mutex::new(SerialConnection {
                port: None,
                connected: false,
                port_name: String::new(),
            }),
            realtime_port: Mutex::new(None),
            log: Mutex::new(Vec::new()),
            abort_streaming: AtomicBool::new(false),
            is_streaming: AtomicBool::new(false),
        }
    }

    fn push_log(&self, entry: String) {
        if let Ok(mut log) = self.log.lock() {
            log.push(entry);
            if log.len() > 2_000 {
                let excess = log.len() - 2_000;
                log.drain(0..excess);
            }
        }
    }

    pub fn log_snapshot(&self) -> Vec<String> {
        self.log.lock().map(|log| log.clone()).unwrap_or_default()
    }

    pub fn is_connected(&self) -> bool {
        self.connection
            .lock()
            .map(|connection| connection.connected)
            .unwrap_or(false)
    }
}

pub type SharedSerial = Arc<SerialManager>;

pub fn open_port(manager: &SerialManager, port_name: &str, baud: u32) -> Result<(), String> {
    if manager.is_streaming.load(Ordering::SeqCst) {
        return Err("Cannot reconnect while a job is running".to_string());
    }

    let mut connection = manager.connection.lock().map_err(|e| e.to_string())?;
    if connection.connected {
        return Err("Already connected".to_string());
    }

    let port = serialport::new(port_name, baud)
        .timeout(SERIAL_READ_SLICE)
        .data_bits(serialport::DataBits::Eight)
        .stop_bits(serialport::StopBits::One)
        .parity(serialport::Parity::None)
        .flow_control(serialport::FlowControl::None)
        .open()
        .map_err(|e| format!("Failed to open port {}: {}", port_name, e))?;

    let realtime_port = port
        .try_clone()
        .map_err(|e| format!("Failed to clone serial port: {}", e))?;

    *manager.realtime_port.lock().map_err(|e| e.to_string())? = Some(realtime_port);
    connection.port = Some(port);
    connection.connected = true;
    connection.port_name = port_name.to_string();
    drop(connection);

    manager.push_log(format!("[CONNECTED] {} @ {} baud", port_name, baud));
    Ok(())
}

pub fn close_port(manager: &SerialManager) -> Result<(), String> {
    if manager.is_streaming.load(Ordering::SeqCst) {
        return Err("Stop the running job before disconnecting".to_string());
    }

    let mut connection = manager.connection.lock().map_err(|e| e.to_string())?;
    if !connection.connected {
        return Err("Not connected".to_string());
    }

    connection.port = None;
    connection.connected = false;
    connection.port_name.clear();
    *manager.realtime_port.lock().map_err(|e| e.to_string())? = None;
    drop(connection);

    manager.push_log("[DISCONNECTED]".to_string());
    Ok(())
}

pub fn send_realtime(manager: &SerialManager, bytes: &[u8]) -> Result<(), String> {
    let mut realtime = manager.realtime_port.lock().map_err(|e| e.to_string())?;
    let port = realtime
        .as_mut()
        .ok_or_else(|| "Not connected".to_string())?;

    port.write_all(bytes)
        .and_then(|_| port.flush())
        .map_err(|e| format!("Realtime write error: {}", e))?;
    manager.push_log(format!("> [REALTIME] {:02X?}", bytes));
    Ok(())
}

pub fn drain_startup(manager: &SerialManager, timeout: Duration) -> Result<Vec<String>, String> {
    let mut connection = manager.connection.lock().map_err(|e| e.to_string())?;
    let port = connection
        .port
        .as_mut()
        .ok_or_else(|| "Not connected".to_string())?;
    port.set_timeout(Duration::from_millis(50))
        .map_err(|e| format!("Timeout set error: {}", e))?;

    let started = Instant::now();
    let mut last_data = started;
    let mut saw_data = false;
    let mut response = String::new();
    let mut buf = [0u8; 512];
    while started.elapsed() < timeout {
        match port.read(&mut buf) {
            Ok(n) if n > 0 => {
                append_bounded(&mut response, &String::from_utf8_lossy(&buf[..n]));
                saw_data = true;
                last_data = Instant::now();
            }
            Ok(_) => {}
            Err(ref e) if e.kind() == std::io::ErrorKind::TimedOut => {}
            Err(e) => return Err(format!("Startup read error: {}", e)),
        }
        if saw_data
            && started.elapsed() >= Duration::from_secs(1)
            && last_data.elapsed() >= Duration::from_millis(300)
        {
            break;
        }
    }

    let lines: Vec<String> = response
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty())
        .map(str::to_string)
        .collect();
    for line in &lines {
        manager.push_log(format!("< [STARTUP] {}", line));
    }
    Ok(lines)
}

fn terminal_response(response: &str) -> Option<Result<(), String>> {
    response.lines().find_map(|line| {
        let line = line.trim().to_ascii_lowercase();
        if line == "ok" {
            Some(Ok(()))
        } else if line.starts_with("error:") || line.starts_with("alarm:") {
            Some(Err(line))
        } else {
            None
        }
    })
}

fn has_status_report(response: &str) -> bool {
    response
        .lines()
        .any(|line| line.trim().starts_with('<') && line.trim().ends_with('>'))
}

fn status_state(line: &str) -> Option<&str> {
    let report = line.trim().strip_prefix('<')?.strip_suffix('>')?;
    let state = report.split('|').next()?;
    Some(state.split(':').next().unwrap_or(state))
}

fn append_bounded(target: &mut String, value: &str) {
    const MAX_RESPONSE_BYTES: usize = 16 * 1024;
    target.push_str(value);
    if target.len() <= MAX_RESPONSE_BYTES {
        return;
    }
    let mut remove = target.len() - MAX_RESPONSE_BYTES;
    while remove < target.len() && !target.is_char_boundary(remove) {
        remove += 1;
    }
    target.drain(..remove);
}

#[derive(Debug, PartialEq)]
enum StreamWaitAction {
    Wait,
    Probe,
    MissingStatus,
    IdleWithoutAck,
}

struct StreamWatchdog {
    next_probe: Instant,
    awaiting_status_since: Option<Instant>,
    idle_since: Option<Instant>,
}

impl StreamWatchdog {
    fn new(now: Instant) -> Self {
        Self {
            next_probe: now + STREAM_ACK_FAST_TIMEOUT,
            awaiting_status_since: None,
            idle_since: None,
        }
    }

    fn status_received(&mut self, now: Instant, state: &str) -> Result<(), String> {
        self.awaiting_status_since = None;
        self.next_probe = now + STREAM_STATUS_TIMEOUT;
        match state {
            "Run" | "Hold" | "Jog" | "Door" => {
                self.idle_since = None;
                Ok(())
            }
            "Idle" => {
                if self.idle_since.is_none() {
                    self.idle_since = Some(now);
                }
                Ok(())
            }
            "Alarm" => {
                Err("GRBL entered alarm state while waiting for acknowledgement".to_string())
            }
            other => Err(format!(
                "Unexpected GRBL state while waiting for acknowledgement: {}",
                other
            )),
        }
    }

    fn action(&self, now: Instant) -> StreamWaitAction {
        if self
            .idle_since
            .map(|seen| now.duration_since(seen) >= STREAM_STATUS_TIMEOUT)
            .unwrap_or(false)
        {
            return StreamWaitAction::IdleWithoutAck;
        }
        if self
            .awaiting_status_since
            .map(|sent| now.duration_since(sent) >= STREAM_STATUS_TIMEOUT)
            .unwrap_or(false)
        {
            return StreamWaitAction::MissingStatus;
        }
        if self.awaiting_status_since.is_none() && now >= self.next_probe {
            return StreamWaitAction::Probe;
        }
        StreamWaitAction::Wait
    }

    fn probe_sent(&mut self, now: Instant) {
        self.awaiting_status_since = Some(now);
    }
}

pub fn is_idle_status(response: &str) -> bool {
    has_machine_state(response, "Idle")
}

pub fn is_alarm_status(response: &str) -> bool {
    response.lines().any(|line| {
        line.trim()
            .strip_prefix('<')
            .and_then(|line| line.split('|').next())
            .map(|state| state.starts_with("Alarm"))
            .unwrap_or(false)
    })
}

fn has_machine_state(response: &str, expected: &str) -> bool {
    response.lines().any(|line| {
        line.trim()
            .strip_prefix('<')
            .and_then(|line| line.split('|').next())
            .map(|state| state == expected)
            .unwrap_or(false)
    })
}

pub fn send_and_wait(manager: &SerialManager, line: &str) -> Result<String, String> {
    send_and_wait_timeout(manager, line, Duration::from_secs(5))
}

pub fn send_and_wait_streaming(manager: &SerialManager, line: &str) -> Result<String, String> {
    send_and_wait_internal(manager, line, None)
}

pub fn send_and_wait_timeout(
    manager: &SerialManager,
    line: &str,
    timeout: Duration,
) -> Result<String, String> {
    send_and_wait_internal(manager, line, Some(timeout))
}

fn send_and_wait_internal(
    manager: &SerialManager,
    line: &str,
    fixed_timeout: Option<Duration>,
) -> Result<String, String> {
    let command = line.trim();
    if command.is_empty() {
        return Err("Empty command".to_string());
    }

    let mut connection = manager.connection.lock().map_err(|e| e.to_string())?;
    let port = connection
        .port
        .as_mut()
        .ok_or_else(|| "Not connected".to_string())?;

    let payload = format!("{}\n", command);
    port.write_all(payload.as_bytes())
        .and_then(|_| port.flush())
        .map_err(|e| format!("Write error: {}", e))?;
    manager.push_log(format!("> {}", command));

    port.set_timeout(SERIAL_READ_SLICE)
        .map_err(|e| format!("Timeout set error: {}", e))?;

    let started = Instant::now();
    let mut response = String::new();
    let mut line_buffer = String::new();
    let mut last_status: Option<String> = None;
    let mut watchdog = fixed_timeout
        .is_none()
        .then(|| StreamWatchdog::new(started));
    let mut buf = [0u8; 512];

    loop {
        if manager.is_streaming.load(Ordering::SeqCst)
            && manager.abort_streaming.load(Ordering::SeqCst)
        {
            return Err("Streaming aborted by user".to_string());
        }

        match port.read(&mut buf) {
            Ok(n) if n > 0 => {
                let chunk = String::from_utf8_lossy(&buf[..n]);
                append_bounded(&mut response, &chunk);
                append_bounded(&mut line_buffer, &chunk);
                if let Some(outcome) = terminal_response(&line_buffer) {
                    let response = response.trim().to_string();
                    manager.push_log(format!("< {}", response));
                    return outcome
                        .map(|_| response.clone())
                        .map_err(|terminal| format!("GRBL rejected '{}': {}", command, terminal));
                }
                while let Some(end) = line_buffer.find('\n') {
                    let raw: String = line_buffer.drain(..=end).collect();
                    if let Some(state) = status_state(&raw) {
                        last_status = Some(state.to_string());
                        if let Some(watchdog) = watchdog.as_mut() {
                            watchdog.status_received(Instant::now(), state)?;
                        }
                    }
                }
            }
            Ok(_) => {}
            Err(ref e) if e.kind() == std::io::ErrorKind::TimedOut => {}
            Err(e) => return Err(format!("Read error: {}", e)),
        }

        if let Some(timeout) = fixed_timeout {
            if started.elapsed() >= timeout {
                return Err(format!("Timeout waiting for response to: {}", command));
            }
            continue;
        }

        let now = Instant::now();
        match watchdog.as_ref().map(|watchdog| watchdog.action(now)) {
            Some(StreamWaitAction::Probe) => {
                send_realtime(manager, b"?")?;
                if let Some(watchdog) = watchdog.as_mut() {
                    watchdog.probe_sent(now);
                }
            }
            Some(StreamWaitAction::MissingStatus) => {
                return Err(format!(
                    "No GRBL acknowledgement or status response for '{}'{}",
                    command,
                    last_status
                        .as_ref()
                        .map(|status| format!("; last status: {}", status))
                        .unwrap_or_default()
                ));
            }
            Some(StreamWaitAction::IdleWithoutAck) => {
                return Err(format!(
                    "GRBL became Idle without acknowledging '{}'; command was not resent",
                    command
                ));
            }
            _ => {}
        }
    }
}

pub fn query_status(manager: &SerialManager) -> Result<String, String> {
    if manager.is_streaming.load(Ordering::SeqCst) && manager.abort_streaming.load(Ordering::SeqCst)
    {
        return Err("Streaming aborted by user".to_string());
    }

    send_realtime(manager, b"?")?;
    let mut connection = manager.connection.lock().map_err(|e| e.to_string())?;
    let port = connection
        .port
        .as_mut()
        .ok_or_else(|| "Not connected".to_string())?;
    port.set_timeout(SERIAL_READ_SLICE)
        .map_err(|e| format!("Timeout set error: {}", e))?;

    let started = Instant::now();
    let mut response = String::new();
    let mut buf = [0u8; 256];
    while started.elapsed() < Duration::from_secs(2) {
        if manager.is_streaming.load(Ordering::SeqCst)
            && manager.abort_streaming.load(Ordering::SeqCst)
        {
            return Err("Streaming aborted by user".to_string());
        }

        match port.read(&mut buf) {
            Ok(n) if n > 0 => {
                response.push_str(&String::from_utf8_lossy(&buf[..n]));
                if has_status_report(&response) {
                    let response = response.trim().to_string();
                    manager.push_log(format!("< {}", response));
                    return Ok(response);
                }
            }
            Ok(_) => continue,
            Err(ref e) if e.kind() == std::io::ErrorKind::TimedOut => continue,
            Err(e) => return Err(format!("Read error: {}", e)),
        }
    }
    Err("Timeout waiting for status report".to_string())
}

pub fn list_ports() -> Vec<SerialPortInfo> {
    serialport::available_ports().unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::{
        has_status_report, is_alarm_status, is_idle_status, status_state, terminal_response,
        StreamWaitAction, StreamWatchdog,
    };
    use std::time::{Duration, Instant};

    #[test]
    fn accepts_exact_ok_line() {
        assert!(matches!(
            terminal_response("[MSG:Ready]\r\nok\r\n"),
            Some(Ok(()))
        ));
    }

    #[test]
    fn does_not_accept_ok_inside_another_word() {
        assert!(terminal_response("[MSG:look here]\r\n").is_none());
    }

    #[test]
    fn rejects_grbl_error_and_alarm() {
        assert!(matches!(terminal_response("error:20\r\n"), Some(Err(_))));
        assert!(matches!(terminal_response("ALARM:1\r\n"), Some(Err(_))));
    }

    #[test]
    fn recognizes_only_complete_status_reports() {
        assert!(has_status_report("<Idle|MPos:0.000,0.000,0.000>\r\n"));
        assert!(!has_status_report("ok\r\nstatus > pending\r\n"));
        assert!(!has_status_report("<Idle|MPos:0.000"));
    }

    #[test]
    fn recognizes_idle_status_only() {
        assert!(is_idle_status("<Idle|MPos:0.000,0.000,0.000>\r\n"));
        assert!(!is_idle_status("<Run|MPos:0.000,0.000,0.000>\r\n"));
        assert!(!is_idle_status("<Hold:0|MPos:0.000,0.000,0.000>\r\n"));
        assert!(is_alarm_status("<Alarm:3|MPos:0.000,0.000,0.000>\r\n"));
    }

    #[test]
    fn extracts_base_status_state() {
        assert_eq!(status_state("<Hold:0|MPos:0,0,0>\r\n"), Some("Hold"));
        assert_eq!(status_state("ok\r\n"), None);
    }

    #[test]
    fn keeps_waiting_while_grbl_reports_run() {
        let started = Instant::now();
        let mut watchdog = StreamWatchdog::new(started);
        assert_eq!(
            watchdog.action(started + Duration::from_secs(5)),
            StreamWaitAction::Probe
        );
        watchdog.probe_sent(started + Duration::from_secs(5));
        watchdog
            .status_received(started + Duration::from_millis(5_100), "Run")
            .unwrap();
        assert_eq!(
            watchdog.action(started + Duration::from_secs(6)),
            StreamWaitAction::Wait
        );
        assert_eq!(
            watchdog.action(started + Duration::from_millis(7_100)),
            StreamWaitAction::Probe
        );
    }

    #[test]
    fn fails_when_probe_is_unanswered_or_idle_has_no_ack() {
        let started = Instant::now();
        let mut missing = StreamWatchdog::new(started);
        missing.probe_sent(started);
        assert_eq!(
            missing.action(started + Duration::from_secs(2)),
            StreamWaitAction::MissingStatus
        );

        let mut idle = StreamWatchdog::new(started);
        idle.status_received(started, "Idle").unwrap();
        assert_eq!(
            idle.action(started + Duration::from_secs(2)),
            StreamWaitAction::IdleWithoutAck
        );
    }
}
