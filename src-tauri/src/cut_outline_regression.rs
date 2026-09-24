use super::cut_outline::{generate, CutOutlineResult};

fn raster(w: usize, h: usize, background: [u8; 4], ink: [u8; 4], inside: impl Fn(f64, f64) -> bool) -> Vec<u8> {
    (0..w*h).flat_map(|i| if inside((i%w) as f64 + 0.5, (i/w) as f64 + 0.5) { ink } else { background }).collect()
}
fn circle() -> Vec<u8> { raster(240, 240, [255;4], [0,0,0,255], |x,y| (x-120.).hypot(y-120.) < 80.) }
fn world(result: &CutOutlineResult) -> Vec<(f64,f64)> {
    result.contours[0].points.iter().map(|p| (p.x+result.center_xmm-result.width_mm/2.,p.y+result.center_ymm-result.height_mm/2.)).collect()
}
fn segment_distance(p:(f64,f64), a:(f64,f64), b:(f64,f64)) -> f64 {
    let d=(b.0-a.0,b.1-a.1); let t=(((p.0-a.0)*d.0+(p.1-a.1)*d.1)/(d.0*d.0+d.1*d.1)).clamp(0.,1.);
    (p.0-a.0-t*d.0).hypot(p.1-a.1-t*d.1)
}
fn distance(p:(f64,f64), path:&[(f64,f64)]) -> f64 {
    (0..path.len()).map(|i| segment_distance(p,path[i],path[(i+1)%path.len()])).fold(f64::INFINITY,f64::min)
}
#[test]
fn transparent_black_and_white_art_have_the_same_silhouette() {
    for ink in [[0,0,0,255], [255;4]] {
        let pixels=raster(120,120,[0;4],ink,|x,y| (30. ..90.).contains(&x)&&(30. ..90.).contains(&y));
        let result=generate(120,120,pixels,12.,12.,50.,1.,0.1).expect("transparent art");
        assert!((result.width_mm-8.).abs()<0.15,"width {}",result.width_mm);
    }
}
#[test]
fn artwork_touching_border_is_not_counted_as_background_noise() {
    let pixels=raster(120,120,[255;4],[0,0,0,255],|x,y| x<65. && (20. ..100.).contains(&y));
    let result=generate(120,120,pixels,12.,12.,50.,0.,0.05).expect("edge art");
    assert!((result.width_mm-6.5).abs()<0.15);
}
#[test]
fn a_ring_has_only_its_outer_silhouette() {
    let pixels=raster(240,240,[255;4],[0,0,0,255],|x,y| {let r=(x-120.).hypot(y-120.); r<80. && r>60.});
    let result=generate(240,240,pixels,24.,24.,50.,0.,0.1).unwrap();
    assert!((result.width_mm-16.).abs()<0.2,"wrong ring diameter {}",result.width_mm);
    assert!(world(&result).iter().all(|p| (p.0-12.).hypot(p.1-12.)>7.8));
}
#[test]
fn circle_has_no_spikes_or_pixel_steps() {
    let result=generate(240,240,circle(),24.,24.,50.,0.,0.1).unwrap();
    let max_error=world(&result).iter().map(|p|((p.0-12.).hypot(p.1-12.)-8.).abs()).fold(0.,f64::max);
    assert!(max_error<0.12,"radial error {max_error}");
    assert!(result.contours[0].points.len()<250);
}
#[test]
fn margin_is_measured_on_segments_not_just_bounding_box() {
    let base=generate(240,240,circle(),24.,24.,50.,0.,0.1).unwrap(); let base=world(&base);
    for margin in [0.05,0.5,1.,2.] {
        let result=generate(240,240,circle(),24.,24.,50.,margin,0.1).unwrap(); let path=world(&result);
        let mut worst:f64=0.;
        for i in 0..path.len() { let a=path[i]; let b=path[(i+1)%path.len()]; for t in [0.,0.25,0.5,0.75] {
            worst=worst.max((distance((a.0+(b.0-a.0)*t,a.1+(b.1-a.1)*t),&base)-margin).abs());
        } }
        assert!(worst<0.015,"margin {margin}: error {worst}");
    }
}

#[test]
fn black_near_black_and_colored_backgrounds() {
    for bg in [[255;4],[150,150,150,255],[70,130,220,255]] {
        for ink in [[0,0,0,255],[12,12,12,255]] {
            let pixels=raster(120,120,bg,ink,|x,y|(30. ..90.).contains(&x)&&(30. ..90.).contains(&y));
            let result=generate(120,120,pixels,12.,12.,50.,1.,0.1).unwrap();
            assert!((result.width_mm-8.).abs()<0.1);
            assert!((result.center_xmm-6.).abs()<0.05);
        }
    }
}
#[test]
fn largest_island_ignores_noise_and_small_components() {
    let pixels=raster(240,240,[255;4],[0,0,0,255],|x,y| (x-120.).hypot(y-120.)<60. || (x-20.).hypot(y-20.)<10. || (x<5.&&y<5.));
    let result=generate(240,240,pixels,24.,24.,50.,0.,0.1).unwrap();
    assert_eq!(result.contours.len(),1);
    assert!((result.width_mm-12.).abs()<0.1);
    assert!((result.center_xmm-12.).abs()<0.05);
}
#[test]
fn sensitivity_preserves_connected_low_contrast_detail() {
    let mut pixels=raster(120,120,[255;4],[0,0,0,255],|x,y|(30. ..70.).contains(&x)&&(30. ..90.).contains(&y));
    for y in 30..90 {for x in 70..90 {pixels[(y*120+x)*4..(y*120+x)*4+4].copy_from_slice(&[200,200,200,255]);}}
    let low=generate(120,120,pixels.clone(),12.,12.,0.,0.,0.05).unwrap();
    let high=generate(120,120,pixels,12.,12.,100.,0.,0.05).unwrap();
    assert!(high.width_mm>low.width_mm+1.8);
}
#[test]
fn subpixel_diagonal_and_anisotropic_pixels_have_a_physical_offset() {
    let pixels=raster(160,160,[255;4],[0,0,0,255],|x,y|(x-80.).abs()+(y-80.).abs()<55.);
    let base=world(&generate(160,160,pixels.clone(),32.,16.,50.,0.,0.08).unwrap());
    for margin in [0.5,1.,2.] {
        let path=world(&generate(160,160,pixels.clone(),32.,16.,50.,margin,0.08).unwrap());
        for i in 0..path.len() {for t in [0.,0.5] {let a=path[i];let b=path[(i+1)%path.len()];
            assert!((distance((a.0+(b.0-a.0)*t,a.1+(b.1-a.1)*t),&base)-margin).abs()<0.01);
        }}
    }
}
fn assert_simple(path:&[(f64,f64)]) {
    fn cross(a:(f64,f64),b:(f64,f64),c:(f64,f64))->f64 {(b.0-a.0)*(c.1-a.1)-(b.1-a.1)*(c.0-a.0)}
    for i in 0..path.len() {for j in i+2..path.len() {
        if i==0&&j==path.len()-1 {continue;}
        let(a,b,c,d)=(path[i],path[(i+1)%path.len()],path[j],path[(j+1)%path.len()]);
        assert!(!(cross(a,b,c)*cross(a,b,d)< -1e-12 && cross(c,d,a)*cross(c,d,b)< -1e-12),"self intersection");
    }}
}
#[test]
fn concave_corners_and_narrow_gaps_have_no_self_intersections() {
    let pixels=raster(240,240,[255;4],[0,0,0,255],|x,y|(40. ..200.).contains(&x)&&(40. ..200.).contains(&y)&&!(x>100.&&x<130.&&y<150.));
    let base=world(&generate(240,240,pixels.clone(),24.,24.,50.,0.,0.1).unwrap());
    for margin in [0.5,1.,2.] {
        let path=world(&generate(240,240,pixels.clone(),24.,24.,50.,margin,0.1).unwrap());
        assert_simple(&path);
        for i in 0..path.len() {let a=path[i];let b=path[(i+1)%path.len()];
            for t in [0.,0.25,0.5,0.75] {assert!((distance((a.0+(b.0-a.0)*t,a.1+(b.1-a.1)*t),&base)-margin).abs()<0.015);}
        }
    }
}
#[test]
fn empty_and_invalid_inputs_return_structured_errors() {
    assert_eq!(generate(10,10,vec![255;400],10.,10.,50.,0.,0.1).unwrap_err().code,"empty_mask");
    assert_eq!(generate(10,10,vec![0;400],10.,10.,50.,0.,0.1).unwrap_err().code,"empty_mask");
    for (w,h,pixels,width,spacing,smoothing) in [(usize::MAX,2,vec![],10.,0.,0.1),(10,10,vec![],10.,0.,0.1),(10,10,vec![255;400],f64::NAN,0.,0.1),(10,10,vec![255;400],10.,-1.,0.1),(10,10,vec![255;400],10.,0.,f64::NAN),(2001,2000,vec![],10.,0.,0.1)] {
        assert_eq!(generate(w,h,pixels,width,10.,50.,spacing,smoothing).unwrap_err().code,"invalid_input");
    }
}
#[test]
fn zero_smoothing_and_large_images_remain_bounded() {
    for smoothing in [0.,0.1,0.5] {
        let pixels=raster(1000,1000,[255;4],[0,0,0,255],|x,y|(x-500.).hypot(y-500.)<300.);
        let result=generate(1000,1000,pixels,100.,100.,50.,1.,smoothing).unwrap();
        assert!(result.contours[0].points.len()<5000);
        assert!((result.width_mm-62.).abs()<0.2);
    }
}
#[test]
fn serialization_matches_vector_contour_and_restores_world_bounds() {
    let result=generate(240,240,circle(),24.,24.,50.,1.,0.1).unwrap();
    let value=serde_json::to_value(&result).unwrap();
    for key in ["widthMm","heightMm","centerXmm","centerYmm"] {assert!(value[key].is_number(),"missing {key}");}
    assert_eq!(value["contours"][0]["fillRule"],"nonzero");
    assert_eq!(value["contours"][0]["closed"],true);
    assert!(value["contours"][0]["fill"].is_null());
    for p in &result.contours[0].points {assert!(p.x>=0.&&p.x<=result.width_mm+1e-9&&p.y>=0.&&p.y<=result.height_mm+1e-9);}
    assert!((result.center_xmm-12.).abs()<0.05);
    assert_simple(&world(&result));
}
#[test]
#[ignore = "writes visual QA artifact when requested"]
fn export_visual_comparison() {
    let label=std::env::var("OUTLINE_QA_LABEL").unwrap_or_else(|_|"current".into());
    let mut svg=String::from("<svg xmlns='http://www.w3.org/2000/svg' width='1000' height='400' viewBox='0 0 1000 400'><rect width='100%' height='100%' fill='white'/>");
    for (n,name) in ["circle","ring","diagonal","concave"].iter().enumerate() {
        let pixels=raster(240,240,[255;4],[0,0,0,255],|x,y| match n {0=>(x-120.).hypot(y-120.)<80.,1=>{let r=(x-120.).hypot(y-120.);r<80.&&r>60.},2=> (x-120.).abs()+(y-120.).abs()<80.,_=> (40. ..200.).contains(&x)&&(40. ..200.).contains(&y)&&!(x>100.&&y<130.)});
        svg+=&format!("<g transform='translate({},40)'><text x='10' y='-15' font-size='16'>{name}: 1 mm</text><g transform='scale(10)'>",n*250);
        for y in 0..240 { for x in 0..240 { if pixels[(y*240+x)*4]==0 { svg+=&format!("<rect x='{}' y='{}' width='.101' height='.101' fill='#222'/>",x as f64/10.,y as f64/10.); } } }
        if let Ok(result)=generate(240,240,pixels,24.,24.,50.,1.,0.1) { let data=world(&result).iter().map(|p|format!("{},{}",p.0,p.1)).collect::<Vec<_>>().join(" "); svg+=&format!("<polygon points='{data}' stroke='#dc2626' stroke-width='.06' fill='none'/>"); }
        svg+="</g></g>";
    }
    svg+="</svg>";
    std::fs::write(format!("../artifacts/cut-outline-{label}.svg"),svg).unwrap();
}
