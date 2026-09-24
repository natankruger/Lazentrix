//! Offline QA only. No Tauri window or connection to the laser.
#[path = "../src/cut_outline.rs"]
mod cut_outline;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    assert_eq!(args.len(), 9, "rgba-file width height width-mm height-mm sensitivity spacing-mm smoothing-mm");
    let result = cut_outline::generate(
        args[2].parse().unwrap(), args[3].parse().unwrap(), std::fs::read(&args[1]).unwrap(),
        args[4].parse().unwrap(), args[5].parse().unwrap(), args[6].parse().unwrap(),
        args[7].parse().unwrap(), args[8].parse().unwrap(),
    ).expect("outline generation");
    println!("{}", serde_json::to_string(&result).unwrap());
}
