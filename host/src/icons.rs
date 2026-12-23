//! Turns the manifest icon into the formats each platform needs.

use icns::{IconFamily, Image as IcnsImage, PixelFormat};
use image::codecs::ico::{IcoEncoder, IcoFrame};
use image::{imageops::FilterType, DynamicImage, ExtendedColorType};
use std::fs::File;
use std::path::Path;

pub fn generate(source: &Path, out_dir: &Path) -> Result<(), String> {
    let image = image::open(source).map_err(|e| format!("cannot read icon {}: {e}", source.display()))?;
    std::fs::create_dir_all(out_dir).map_err(|e| e.to_string())?;
    write_ico(&image, &out_dir.join("icon.ico"))?;
    write_icns(&image, &out_dir.join("icon.icns"))
}

fn square(image: &DynamicImage, size: u32) -> image::RgbaImage {
    image.resize_to_fill(size, size, FilterType::Lanczos3).to_rgba8()
}

fn write_ico(image: &DynamicImage, path: &Path) -> Result<(), String> {
    let frames = [16, 32, 48, 64, 128, 256]
        .into_iter()
        .map(|size| {
            IcoFrame::as_png(square(image, size).as_raw(), size, size, ExtendedColorType::Rgba8)
                .map_err(|e| e.to_string())
        })
        .collect::<Result<Vec<_>, _>>()?;
    let file = File::create(path).map_err(|e| e.to_string())?;
    IcoEncoder::new(file).encode_images(&frames).map_err(|e| e.to_string())
}

fn write_icns(image: &DynamicImage, path: &Path) -> Result<(), String> {
    let mut family = IconFamily::new();
    for size in [16, 32, 64, 128, 256, 512, 1024] {
        let pixels = square(image, size).into_raw();
        let icon = IcnsImage::from_data(PixelFormat::RGBA, size, size, pixels).map_err(|e| e.to_string())?;
        family.add_icon(&icon).map_err(|e| e.to_string())?;
    }
    let file = File::create(path).map_err(|e| e.to_string())?;
    family.write(file).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn writes_both_icon_formats() {
        let dir = std::env::temp_dir().join(format!("gse-icons-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("source.png");
        image::RgbaImage::from_pixel(300, 200, image::Rgba([1, 2, 3, 255])).save(&source).unwrap();
        super::generate(&source, &dir).unwrap();
        for name in ["icon.ico", "icon.icns"] {
            assert!(std::fs::metadata(dir.join(name)).unwrap().len() > 0, "{name}");
        }
    }
}
