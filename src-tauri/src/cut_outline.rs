use clipper2_rust::{area, inflate_paths_64, trim_collinear_64, union_subjects_64, EndType, FillRule, JoinType, Path64, Point64};
use img2svg::{bezier_fitter::{BezierCurve, BezierFitter}, vectorizer::{marching_squares_contours, Point}};
use serde::Serialize;

const SCALE: f64 = 1_000_000.;
const MAX_PIXELS: usize = 4_000_000;
const MAX_POINTS: usize = 250_000;

#[derive(Debug, Serialize)]
pub struct OutlineError { pub code: &'static str, pub message: String }
impl OutlineError {
    pub fn processing(message: &str) -> Self { Self { code: "processing", message: message.into() } }
    fn invalid() -> Self { Self { code: "invalid_input", message: "Dimensões, pixels ou parâmetros de contorno inválidos.".into() } }
    fn empty() -> Self { Self { code: "empty_mask", message: "Nenhuma silhueta válida encontrada. Ajuste a sensibilidade ou verifique o fundo da imagem.".into() } }
}
#[derive(Debug, Serialize)]
pub struct VectorPoint { pub x: f64, pub y: f64 }
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VectorContour {
    pub points: Vec<VectorPoint>, pub closed: bool, pub fill: Option<String>, pub stroke: String, pub fill_rule: &'static str,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CutOutlineResult {
    pub contours: Vec<VectorContour>, pub width_mm: f64, pub height_mm: f64,
    pub center_xmm: f64, pub center_ymm: f64,
}

pub fn generate(width: usize, height: usize, pixels: Vec<u8>, width_mm: f64, height_mm: f64,
    sensitivity: f64, spacing_mm: f64, smoothing_mm: f64) -> Result<CutOutlineResult, OutlineError> {
    let count = width.checked_mul(height).ok_or_else(OutlineError::invalid)?;
    if width < 2 || height < 2 || count > MAX_PIXELS || pixels.len() != count * 4
        || ![width_mm, height_mm, sensitivity, spacing_mm, smoothing_mm].iter().all(|n| n.is_finite())
        || !(0.001..=10000.).contains(&width_mm) || !(0.001..=10000.).contains(&height_mm)
        || !(0. ..=100.).contains(&sensitivity) || !(0. ..=1000.).contains(&spacing_mm)
        || !(0. ..=10.).contains(&smoothing_mm) { return Err(OutlineError::invalid()); }
    let sx = width_mm / width as f64;
    let sy = height_mm / height as f64;
    let mask = silhouette(make_mask(width, height, &pixels, sensitivity), width, height, (0.01 / (sx*sy)).ceil() as usize)?;
    // Select by geometric area, not img2svg's per-color pixel count (shared by holes).
    let mut boundary = marching_squares_contours(&mask, width, height).into_iter()
        .max_by(|a,b| signed_area(a).abs().total_cmp(&signed_area(b).abs())).ok_or_else(OutlineError::empty)?;
    if boundary.len() > MAX_POINTS { return Err(OutlineError::processing("Contorno complexo demais. Reduza a resolução ou remova ruído.")); }
    if boundary.len()>1 && dist(&boundary[0],boundary.last().unwrap())<1e-9 { boundary.pop(); }
    for p in &mut boundary { p.x *= sx; p.y *= sy; }
    if boundary.len()<3 { return Err(OutlineError::empty()); }
    // All geometry is in millimeters, including non-square source pixels.
    let pixel = sx.min(sy);
    let flatten_error = (pixel * 0.04).min(0.004).max(0.00001);
    let tolerance = smoothing_mm;
    let path = smooth_boundary(&boundary, tolerance, flatten_error)?;
    let integer: Path64 = path.iter().map(|p| Point64::new((p.x*SCALE).round() as i64, (p.y*SCALE).round() as i64)).collect();
    let mut base = largest(union_subjects_64(&vec![integer], FillRule::NonZero))?;
    if area(&base)<0. { base.reverse(); }
    let mut result = if spacing_mm > 0. {
        // Chord error is independent of smoothing; never re-fit or coarsely simplify an offset.
        let arc_error = flatten_error.min(spacing_mm * 0.01);
        largest(inflate_paths_64(&vec![base], spacing_mm*SCALE, JoinType::Round, EndType::Polygon, 2., arc_error*SCALE))?
    } else { base };
    result = trim_collinear_64(&result, false);
    if result.len()<3 || result.len()>MAX_POINTS { return Err(OutlineError::processing("Limite de pontos do contorno excedido.")); }
    let min_x=result.iter().map(|p|p.x).min().unwrap() as f64/SCALE;
    let min_y=result.iter().map(|p|p.y).min().unwrap() as f64/SCALE;
    let max_x=result.iter().map(|p|p.x).max().unwrap() as f64/SCALE;
    let max_y=result.iter().map(|p|p.y).max().unwrap() as f64/SCALE;
    Ok(CutOutlineResult {
        contours: vec![VectorContour { points: result.into_iter().map(|p| VectorPoint{x:p.x as f64/SCALE-min_x,y:p.y as f64/SCALE-min_y}).collect(), closed:true,fill:None,stroke:"#dc2626".into(),fill_rule:"nonzero" }],
        width_mm:max_x-min_x,height_mm:max_y-min_y,center_xmm:(min_x+max_x)/2.,center_ymm:(min_y+max_y)/2.,
    })
}

fn largest(paths: Vec<Path64>) -> Result<Path64, OutlineError> {
    paths.into_iter().filter(|p|p.len()>=3).max_by(|a,b|area(a).abs().total_cmp(&area(b).abs())).ok_or_else(OutlineError::empty)
}
fn color_distance(a: &[u8], b: &[u8]) -> f64 {
    ((0..3).map(|i|(a[i] as f64-b[i] as f64).powi(2)).sum::<f64>()/3.).sqrt()
}
fn percentile(values: &mut [f64], fraction: f64) -> f64 {
    if values.is_empty() { return 0.; }
    values.sort_unstable_by(f64::total_cmp);
    values[((values.len()-1) as f64*fraction).round() as usize]
}
fn make_mask(w: usize, h: usize, rgba: &[u8], sensitivity: f64) -> Vec<bool> {
    let border: Vec<&[u8]> = (0..w*h).filter(|i|i%w==0 || i%w==w-1 || i/w==0 || i/w==h-1).map(|i|&rgba[i*4..i*4+4]).collect();
    // Transparent artwork has no RGB background. In particular, transparent black is NOT ink.
    if border.iter().filter(|p|p[3]<16).count()*10 >= border.len() {
        let threshold = 192. - sensitivity*1.28;
        return rgba.chunks_exact(4).map(|p|p[3] as f64>=threshold).collect();
    }
    let mut bins = vec![0usize;4096];
    let key=|p:&[u8]| ((p[0] as usize/16)*16+p[1] as usize/16)*16+p[2] as usize/16;
    for p in &border { if p[3]>240 { bins[key(p)]+=1; } }
    let dominant=(0..bins.len()).max_by_key(|&i|bins[i]).unwrap();
    let mut bg=[255u8;3];
    for c in 0..3 {
        let mut samples:Vec<f64>=border.iter().filter(|p|p[3]>240 && key(p)==dominant).map(|p|p[c] as f64).collect();
        if !samples.is_empty() { bg[c]=percentile(&mut samples,0.5).round() as u8; }
    }
    // Estimate noise only from the background cluster, excluding artwork touching the frame.
    let mut noise:Vec<f64>=border.iter().filter(|p|p[3]>240 && color_distance(p,&bg)<24.).map(|p|color_distance(p,&bg)).collect();
    let floor=(percentile(&mut noise,0.95)*1.5+2.).max(3.);
    let contrast:Vec<f64>=rgba.chunks_exact(4).map(|p|color_distance(p,&bg)*p[3] as f64/255.).collect();
    let mut hist=[0usize;256];
    for d in &contrast { hist[d.round().clamp(0.,255.) as usize]+=1; }
    // Otsu's plateau midpoint avoids picking the first (near-background) bin for pure black/white.
    let total=contrast.len() as f64;
    let sum: f64=hist.iter().enumerate().map(|(i,n)|i as f64*(*n as f64)).sum();
    let (mut count,mut partial,mut best,mut first,mut last)=(0.,0.,-1.,0usize,0usize);
    for (i,n) in hist.iter().enumerate() {
        count+=*n as f64; partial+=i as f64*(*n as f64);
        if count==0. || count==total { continue; }
        let score=count*(total-count)*(partial/count-(sum-partial)/(total-count)).powi(2);
        if score>best*(1.+1e-10) { best=score;first=i;last=i; }
        else if (score-best).abs()<=best.abs()*1e-10 { last=i; }
    }
    let peak=hist.iter().rposition(|n|*n>0).unwrap_or(0) as f64;
    let threshold=(((first+last) as f64/2.)*(1.75-sensitivity*0.015)).min(peak*0.9).max(floor*(1.5-sensitivity*0.01));
    contrast.iter().map(|d|*d>threshold).collect()
}

fn neighbors(i:usize,w:usize,h:usize) -> impl Iterator<Item=usize> {
    [if i%w>0 {Some(i-1)} else {None},if i%w+1<w {Some(i+1)} else {None},if i>=w {Some(i-w)} else {None},if i/w+1<h {Some(i+w)} else {None}].into_iter().flatten()
}
fn silhouette(mut mask:Vec<bool>,w:usize,h:usize,min_area:usize) -> Result<Vec<bool>,OutlineError> {
    let mut largest=Vec::new(); let mut queue=Vec::new();
    for seed in 0..mask.len() {
        if !mask[seed] {continue;}
        queue.clear();queue.push(seed);mask[seed]=false;let mut head=0;
        while head<queue.len() { let i=queue[head];head+=1;for n in neighbors(i,w,h) {if mask[n] {mask[n]=false;queue.push(n);}} }
        if queue.len()>largest.len() {std::mem::swap(&mut queue,&mut largest);}
    }
    if largest.len()<min_area.max(3) {return Err(OutlineError::empty());}
    for i in largest {mask[i]=true;}
    let mut exterior=vec![false;w*h];queue.clear();
    for i in 0..mask.len() {if (i%w==0||i%w==w-1||i/w==0||i/w==h-1)&&!mask[i] {exterior[i]=true;queue.push(i);}}
    let mut head=0;
    while head<queue.len() {let i=queue[head];head+=1;for n in neighbors(i,w,h) {if !mask[n]&&!exterior[n] {exterior[n]=true;queue.push(n);}}}
    Ok(exterior.into_iter().map(|outside|!outside).collect())
}
fn dist(a:&Point,b:&Point)->f64 {(a.x-b.x).hypot(a.y-b.y)}
fn signed_area(p:&[Point])->f64 {(0..p.len()).map(|i|p[i].x*p[(i+1)%p.len()].y-p[(i+1)%p.len()].x*p[i].y).sum::<f64>()/2.}
fn segment_distance(p:&Point,a:&Point,b:&Point)->f64 {
    let dx=b.x-a.x;let dy=b.y-a.y;let length=dx*dx+dy*dy;
    let t=if length>0. {((p.x-a.x)*dx+(p.y-a.y)*dy)/length} else {0.};let t=t.clamp(0.,1.);
    (p.x-a.x-t*dx).hypot(p.y-a.y-t*dy)
}
fn simplify_open(points:&[Point],epsilon:f64)->Vec<Point> {
    let mut keep=vec![false;points.len()];keep[0]=true;keep[points.len()-1]=true;
    let mut stack=vec![(0,points.len()-1)];
    while let Some((a,b))=stack.pop() {
        let mut worst=epsilon;let mut index=None;
        for i in a+1..b {let d=segment_distance(&points[i],&points[a],&points[b]);if d>worst {worst=d;index=Some(i);}}
        if let Some(i)=index {keep[i]=true;stack.push((a,i));stack.push((i,b));}
    }
    points.iter().zip(keep).filter(|(_,keep)|*keep).map(|(p,_)|p.clone()).collect()
}
fn smooth_boundary(points:&[Point],tolerance:f64,flatness:f64)->Result<Vec<Point>,OutlineError> {
    if tolerance==0. {return Ok(points.to_vec());}
    let filtered = filter_boundary(points, tolerance);
    let points = &filtered;
    let mut output=Vec::new();
    let mut fitted=Vec::new();
    let mut groups=Vec::new();
    let count=4.max(points.len().div_ceil(128));
    // Fit open arcs: fitting a closed path with coincident endpoints can collapse it to a line.
    for k in 0..count {
        let a=k*points.len()/count;let b=(k+1)*points.len()/count;
        let arc:Vec<Point>=(a..=b).map(|i|points[i%points.len()].clone()).collect();
        let simple=simplify_open(&arc,tolerance*0.2);
        let curves=BezierFitter::new(tolerance*0.25).fit_path(&simple,false);
        groups.push((simple, fitted.len(), fitted.len()+curves.len()));
        fitted.extend(curves);
    }
    // Join the fitting arcs with matching tangents, including the closed-path seam.
    for i in 0..fitted.len() {
        let j=(i+1)%fitted.len();
        let a=Point{x:fitted[i].end.x-fitted[i].control2.x,y:fitted[i].end.y-fitted[i].control2.y};
        let b=Point{x:fitted[j].control1.x-fitted[j].start.x,y:fitted[j].control1.y-fitted[j].start.y};
        let la=a.x.hypot(a.y);let lb=b.x.hypot(b.y);
        if la>1e-9 && lb>1e-9 && (a.x*b.x+a.y*b.y)/(la*lb)>0.866 {
            let dx=a.x/la+b.x/lb;let dy=a.y/la+b.y/lb;let len=dx.hypot(dy);
            fitted[i].control2=Point{x:fitted[i].end.x-dx/len*la,y:fitted[i].end.y-dy/len*la};
            fitted[j].control1=Point{x:fitted[j].start.x+dx/len*lb,y:fitted[j].start.y+dy/len*lb};
        }
    }
    for (simple,start,end) in groups {
        let mut candidate=vec![simple[0].clone()];
        for c in &fitted[start..end] {flatten(c.clone(),flatness,0,&mut candidate)?;}
        // The library's relative line tolerance and tangent adjustment can exceed the
        // requested error. Reject that fit locally, preserving the filtered boundary.
        let near=|a:&[Point],b:&[Point]| a.iter().all(|p|b.windows(2).any(|s|segment_distance(p,&s[0],&s[1])<=tolerance*0.3));
        let accepted=if near(&candidate,&simple)&&near(&simple,&candidate) {candidate}else{simple};
        output.extend(accepted.into_iter().skip(if output.is_empty(){0}else{1}));
        if output.len()>MAX_POINTS {return Err(OutlineError::processing("Limite de pontos durante a vetorização."));}
    }
    if output.len()>1 && dist(&output[0],output.last().unwrap())<1e-9 {output.pop();}
    Ok(output)
}
fn filter_boundary(points:&[Point],tolerance:f64)->Vec<Point> {
    // Gaussian filtering along arclength, not vertex indices: diagonals and axes receive
    // the same physical smoothing. Limit displacement to preserve real corners/details.
    let mut lengths=vec![0.];
    for i in 0..points.len() {lengths.push(lengths[i]+dist(&points[i],&points[(i+1)%points.len()]));}
    let total=*lengths.last().unwrap();
    let sigma=(tolerance*2.).min(total/20.);
    points.iter().enumerate().map(|(i,p)| {
        let(mut x,mut y,mut sum)=(0.,0.,0.);
        for k in -8..=8 {
            let z=k as f64/4.;let position=(lengths[i]+sigma*z).rem_euclid(total);
            let j=lengths.partition_point(|l|*l<=position).saturating_sub(1).min(points.len()-1);
            let span=lengths[j+1]-lengths[j];let t=if span>0. {(position-lengths[j])/span}else{0.};
            let a=&points[j];let b=&points[(j+1)%points.len()];let weight=(-z*z/2.).exp();
            x+=(a.x+(b.x-a.x)*t)*weight;y+=(a.y+(b.y-a.y)*t)*weight;sum+=weight;
        }
        let dx=x/sum-p.x;let dy=y/sum-p.y;let factor=(tolerance*0.45/dx.hypot(dy).max(1e-15)).min(1.);
        Point{x:p.x+dx*factor,y:p.y+dy*factor}
    }).collect()
}
fn mid(a:&Point,b:&Point)->Point {Point{x:(a.x+b.x)/2.,y:(a.y+b.y)/2.}}
fn flatten(c:BezierCurve,tolerance:f64,depth:usize,points:&mut Vec<Point>)->Result<(),OutlineError> {
    if points.len()>=MAX_POINTS {return Err(OutlineError::processing("Limite de pontos durante a vetorização."));}
    let error=segment_distance(&c.control1,&c.start,&c.end).max(segment_distance(&c.control2,&c.start,&c.end));
    if error<=tolerance {points.push(c.end);return Ok(());}
    if depth>=24 {return Err(OutlineError::processing("Não foi possível aproximar a curva dentro da tolerância."));}
    let a=mid(&c.start,&c.control1);let b=mid(&c.control1,&c.control2);let d=mid(&c.control2,&c.end);
    let e=mid(&a,&b);let f=mid(&b,&d);let m=mid(&e,&f);
    flatten(BezierCurve{start:c.start,control1:a,control2:e,end:m.clone()},tolerance,depth+1,points)?;
    flatten(BezierCurve{start:m,control1:f,control2:d,end:c.end},tolerance,depth+1,points)
}
