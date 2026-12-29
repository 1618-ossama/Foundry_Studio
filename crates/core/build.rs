fn main() {
    // include_dir! does not track new files on its own.
    println!("cargo:rerun-if-changed=../../samples");
    println!("cargo:rerun-if-changed=../../challenges");
}
