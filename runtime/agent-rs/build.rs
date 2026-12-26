//! Name and icon for Task Manager and the Windows Firewall question.
fn main() {
    println!("cargo:rerun-if-changed=../agent/icon.ico");
    let mut res = winresource::WindowsResource::new();
    res.set_icon("../agent/icon.ico");
    for (k, v) in [("FileDescription", "PC Remote"), ("ProductName", "PC Remote"), ("CompanyName", "PCRemote"), ("LegalCopyright", "github.com/rfibyzan/PCRemote")] {
        res.set(k, v);
    }
    res.compile().expect("resource");
}
