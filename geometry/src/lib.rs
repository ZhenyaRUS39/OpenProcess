use std::cell::RefCell;
use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap};
use std::fmt::Write;

#[derive(Clone, Copy, PartialEq)]
struct Point {
    x: f64,
    y: f64,
}
fn p(x: f64, y: f64) -> Point {
    Point { x, y }
}
impl Point {
    fn distance(self, b: Self) -> f64 {
        (self.x - b.x).abs() + (self.y - b.y).abs()
    }
    fn shift(self, side: Side, amount: f64) -> Self {
        match side {
            Side::Left => p(self.x - amount, self.y),
            Side::Right => p(self.x + amount, self.y),
            Side::Top => p(self.x, self.y - amount),
            Side::Bottom => p(self.x, self.y + amount),
        }
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Side {
    Left,
    Right,
    Top,
    Bottom,
}
impl Side {
    const ALL: [Self; 4] = [Self::Left, Self::Right, Self::Top, Self::Bottom];
    fn horizontal(self) -> bool {
        matches!(self, Self::Left | Self::Right)
    }
    fn opposite(self, other: Self) -> bool {
        self.horizontal() == other.horizontal() && self != other
    }
}

#[derive(Clone, Copy)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[derive(Clone, Copy, PartialEq)]
enum Contour {
    Rect,
    Ellipse,
    Diamond,
    Rounded,
}
impl Contour {
    fn from_code(code: u8) -> Self {
        match code {
            1 => Self::Ellipse,
            2 => Self::Diamond,
            3 => Self::Rounded,
            _ => Self::Rect,
        }
    }
}
impl Rect {
    fn read(v: &[f64]) -> Self {
        Self {
            x: v[0],
            y: v[1],
            w: v[2],
            h: v[3],
        }
    }
    fn inflate(self, d: f64) -> Self {
        Self {
            x: self.x - d,
            y: self.y - d,
            w: self.w + 2. * d,
            h: self.h + 2. * d,
        }
    }
    fn inside(self, a: Point) -> bool {
        self.x < a.x && a.x < self.x + self.w && self.y < a.y && a.y < self.y + self.h
    }
    fn intersects(self, a: Point, b: Point) -> bool {
        if a.x == b.x {
            a.x > self.x
                && a.x < self.x + self.w
                && a.y.max(b.y) > self.y
                && a.y.min(b.y) < self.y + self.h
        } else {
            a.y > self.y
                && a.y < self.y + self.h
                && a.x.max(b.x) > self.x
                && a.x.min(b.x) < self.x + self.w
        }
    }
    fn point(self, side: Side, t: f64) -> Point {
        let t = t.clamp(0., 1.);
        match side {
            Side::Left => p(self.x, self.y + self.h * t),
            Side::Right => p(self.x + self.w, self.y + self.h * t),
            Side::Top => p(self.x + self.w * t, self.y),
            Side::Bottom => p(self.x + self.w * t, self.y + self.h),
        }
    }
    fn on_contour(self, side: Side, t: f64, contour: Contour) -> Point {
        let edge = self.point(side, t);
        if contour == Contour::Rect || self.w == 0. || self.h == 0. {
            return edge;
        }
        let (rx, ry) = (self.w / 2., self.h / 2.);
        let center = p(self.x + rx, self.y + ry);
        let (dx, dy) = (edge.x - center.x, edge.y - center.y);
        let scale = match contour {
            Contour::Ellipse => 1. / (dx / rx).hypot(dy / ry),
            Contour::Diamond => 1. / ((dx / rx).abs() + (dy / ry).abs()),
            Contour::Rounded => {
                let r = 10_f64.min(rx).min(ry);
                let (x0, y0) = (rx - r, ry - r);
                if dx.abs() <= x0 || dy.abs() <= y0 {
                    return edge;
                }
                // Intersect the center ray with the corner's quarter-circle.
                let aa = dx * dx + dy * dy;
                let bb = dx.abs() * x0 + dy.abs() * y0;
                (bb + (bb * bb - aa * (x0 * x0 + y0 * y0 - r * r)).max(0.).sqrt()) / aa
            }
            Contour::Rect => 1.,
        };
        p(center.x + dx * scale, center.y + dy * scale)
    }
    fn nearest(self, point: Point, contour: Contour) -> (Side, f64) {
        if contour != Contour::Rect && self.w > 0. && self.h > 0. {
            let dx = 2. * (point.x - self.x) / self.w - 1.;
            let dy = 2. * (point.y - self.y) / self.h - 1.;
            let mag = dx.abs().max(dy.abs());
            if mag == 0. {
                return (Side::Right, 0.5);
            }
            return if dx.abs() >= dy.abs() {
                (
                    if dx < 0. { Side::Left } else { Side::Right },
                    (dy / mag + 1.) / 2.,
                )
            } else {
                (
                    if dy < 0. { Side::Top } else { Side::Bottom },
                    (dx / mag + 1.) / 2.,
                )
            };
        }
        let horizontal = if self.w > 0. {
            ((point.x - self.x) / self.w).clamp(0., 1.)
        } else {
            0.5
        };
        let vertical = if self.h > 0. {
            ((point.y - self.y) / self.h).clamp(0., 1.)
        } else {
            0.5
        };
        Side::ALL
            .into_iter()
            .map(|side| {
                (
                    side,
                    if side.horizontal() {
                        vertical
                    } else {
                        horizontal
                    },
                )
            })
            .min_by(|a, b| {
                self.point(a.0, a.1)
                    .distance(point)
                    .total_cmp(&self.point(b.0, b.1).distance(point))
            })
            .unwrap()
    }
}

fn clear(path: &[Point], obstacles: &[Rect]) -> bool {
    path.windows(2)
        .all(|s| !obstacles.iter().any(|r| r.intersects(s[0], s[1])))
}
fn simplify(path: &[Point]) -> Vec<Point> {
    let mut result: Vec<Point> = Vec::new();
    for &next in path {
        if result.last() == Some(&next) {
            continue;
        }
        if let [.., a, b] = result.as_slice() {
            let straight = (a.x == b.x && b.x == next.x) || (a.y == b.y && b.y == next.y);
            if straight && a.distance(next) == a.distance(*b) + b.distance(next) {
                result.pop();
            }
        }
        result.push(next);
    }
    result
}
fn sorted_unique(grid: &mut Vec<f64>) {
    grid.sort_by(f64::total_cmp);
    grid.dedup();
}

type State = (usize, usize, u8);
struct Entry {
    state: State,
    cost: f64,
    estimate: f64,
}
impl Ord for Entry {
    fn cmp(&self, other: &Self) -> Ordering {
        other
            .estimate
            .total_cmp(&self.estimate)
            .then_with(|| self.state.cmp(&other.state))
    }
}
impl PartialOrd for Entry {
    fn partial_cmp(&self, b: &Self) -> Option<Ordering> {
        Some(self.cmp(b))
    }
}
impl PartialEq for Entry {
    fn eq(&self, b: &Self) -> bool {
        self.cmp(b) == Ordering::Equal
    }
}
impl Eq for Entry {}

// Search the obstacle boundaries when no simple dogleg can connect the two ports.
fn grid_route(
    start: Point,
    end: Point,
    xs: &[f64],
    ys: &[f64],
    blocks: &[Rect],
) -> Option<Vec<Point>> {
    let origin = (
        xs.iter().position(|&x| x == start.x)?,
        ys.iter().position(|&y| y == start.y)?,
        2,
    );
    let mut queue = BinaryHeap::from([Entry {
        state: origin,
        cost: 0.,
        estimate: start.distance(end),
    }]);
    let mut records = HashMap::from([(origin, (0., None::<State>))]);
    while let Some(Entry { state, cost, .. }) = queue.pop() {
        if cost > records[&state].0 {
            continue;
        }
        let (ix, iy, direction) = state;
        let at = p(xs[ix], ys[iy]);
        if at == end {
            let mut path = vec![];
            let mut cursor = Some(state);
            while let Some(key) = cursor {
                path.push(p(xs[key.0], ys[key.1]));
                cursor = records[&key].1;
            }
            path.reverse();
            return Some(path);
        }
        for (dx, dy, axis) in [(-1, 0, 0), (1, 0, 0), (0, -1, 1), (0, 1, 1)] {
            let (Some(nx), Some(ny)) = (ix.checked_add_signed(dx), iy.checked_add_signed(dy))
            else {
                continue;
            };
            if nx >= xs.len() || ny >= ys.len() {
                continue;
            }
            let next = p(xs[nx], ys[ny]);
            if !clear(&[at, next], blocks) {
                continue;
            }
            let next_cost = cost
                + at.distance(next)
                + if direction != 2 && direction != axis {
                    12.
                } else {
                    0.
                };
            let key = (nx, ny, axis);
            if records.get(&key).is_some_and(|r| r.0 <= next_cost) {
                continue;
            }
            records.insert(key, (next_cost, Some(state)));
            queue.push(Entry {
                state: key,
                cost: next_cost,
                estimate: next_cost + next.distance(end),
            });
        }
    }
    None
}

fn middle_route(a: Point, b: Point, blocks: &[Rect]) -> Vec<Point> {
    let fallback = vec![a, p(a.x, b.y), b];
    if blocks.iter().any(|r| r.inside(a) || r.inside(b)) {
        return fallback;
    }
    let mut xs = vec![(a.x + b.x) / 2.];
    let mut ys = vec![(a.y + b.y) / 2.];
    for r in blocks {
        xs.extend([r.x, r.x + r.w]);
        ys.extend([r.y, r.y + r.h]);
    }
    sorted_unique(&mut xs);
    sorted_unique(&mut ys);
    let mut best = None;
    let mut lowest = f64::INFINITY;
    let mut consider = |candidate: &[Point]| {
        if !clear(candidate, blocks) {
            return;
        }
        let simple = simplify(candidate);
        let length: f64 = simple.windows(2).map(|s| s[0].distance(s[1])).sum();
        let score = length + simple.len() as f64 * 12.;
        if score < lowest {
            lowest = score;
            best = Some(simple);
        }
    };
    consider(&fallback);
    consider(&[a, p(b.x, a.y), b]);
    for &x in &xs {
        consider(&[a, p(x, a.y), p(x, b.y), b]);
    }
    for &y in &ys {
        consider(&[a, p(a.x, y), p(b.x, y), b]);
    }
    if let Some(path) = best {
        return path;
    }
    xs.extend([a.x, b.x]);
    ys.extend([a.y, b.y]);
    sorted_unique(&mut xs);
    sorted_unique(&mut ys);
    grid_route(a, b, &xs, &ys, blocks).unwrap_or(fallback)
}

#[derive(Clone, Copy)]
struct Attachment {
    node: Rect,
    side: Side,
    t: f64,
    contour: Contour,
}
impl Attachment {
    fn read(v: &[f64], contour: u8) -> Self {
        Self {
            node: Rect::read(v),
            side: Side::ALL[v[4] as usize],
            t: v[5],
            contour: Contour::from_code(contour),
        }
    }
    fn exit(self, port: Point) -> Point {
        let r = self.node;
        match self.side {
            Side::Left => p(r.x - 16., port.y),
            Side::Right => p(r.x + r.w + 16., port.y),
            Side::Top => p(port.x, r.y - 16.),
            Side::Bottom => p(port.x, r.y + r.h + 16.),
        }
    }
}
fn lane_offset(index: usize) -> f64 {
    if index == 0 {
        return 0.;
    }
    let distance = index.div_ceil(2) as f64 * 22.;
    if index % 2 == 1 {
        distance
    } else {
        -distance
    }
}

fn route(
    from: Attachment,
    to: Attachment,
    obstacles: &[Rect],
    same: bool,
    lane: usize,
) -> Vec<Point> {
    let a = from.node.on_contour(from.side, from.t, from.contour);
    let b = to.node.on_contour(to.side, to.t, to.contour);
    let start = from.exit(a);
    let end = to.exit(b);
    if same && a.distance(b) < 0.01 {
        let far = a.shift(from.side, 50. + lane as f64 * 18.);
        let lateral = if from.side.horizontal() {
            Side::Top
        } else {
            Side::Left
        };
        let loop_path = |offset| {
            vec![
                a,
                far,
                far.shift(lateral, offset),
                start.shift(lateral, offset),
                start,
                b,
            ]
        };
        let radius = if lane % 2 == 1 { -1. } else { 1. } * (36. + lane as f64 * 10.);
        let above = loop_path(radius);
        return if clear(&above, obstacles) {
            above
        } else {
            loop_path(-radius)
        };
    }
    let anchors: Vec<_> = [&from.node, &to.node]
        .into_iter()
        .filter(|r| r.w > 0. && r.h > 0.)
        .map(|r| r.inflate(8.))
        .collect();
    let lateral = |side: Side| {
        if side.horizontal() {
            Side::Bottom
        } else {
            Side::Right
        }
    };
    let offset = lane_offset(lane);
    // Keep both attachment points fixed. Only the route outside the port stubs fans out.
    for offset in [offset, -offset, 0.] {
        let s = start.shift(lateral(from.side), offset);
        let t = end.shift(lateral(to.side), offset);
        let mut blocks = anchors.clone();
        for r in obstacles {
            let expanded = r.inflate(8. + if offset == 0. { 0. } else { lane as f64 * 18. });
            let stubs = [[start, s], [end, t]];
            let clearance = if stubs.iter().any(|stub| !clear(stub, &[expanded])) {
                r.inflate(8.)
            } else {
                expanded
            };
            blocks.push(clearance);
        }
        if offset != 0. && (!clear(&[start, s], &blocks) || !clear(&[end, t], &blocks)) {
            continue;
        }
        let mut middle = None;
        if from.side.opposite(to.side) {
            let (c, d) = if from.side.horizontal() {
                let limit = (s.x - t.x).abs() / 3.;
                let x = (s.x + t.x) / 2. + offset.clamp(-limit, limit);
                (p(x, s.y), p(x, t.y))
            } else {
                let limit = (s.y - t.y).abs() / 3.;
                let y = (s.y + t.y) / 2. + offset.clamp(-limit, limit);
                (p(s.x, y), p(t.x, y))
            };
            let candidate = [s, c, d, t];
            if clear(&candidate, &blocks) {
                middle = Some(candidate.to_vec());
            }
        }
        let middle = middle.unwrap_or_else(|| middle_route(s, t, &blocks));
        if offset != 0. && !clear(&middle, &blocks) {
            continue;
        }
        let mut points = vec![a, start];
        points.extend(middle);
        points.extend([end, b]);
        return simplify(&points);
    }
    unreachable!("the base lane always returns a route")
}

fn svg_path(points: &[Point], previous: &[(Point, Point)]) -> String {
    let Some(first) = points.first() else {
        return String::new();
    };
    let mut text = format!("M {} {}", first.x, first.y);
    for pair in points.windows(2) {
        let horizontal = pair[0].y == pair[1].y;
        let orient = |pt: Point| if horizontal { pt } else { p(pt.y, pt.x) };
        let a = orient(pair[0]);
        let b = orient(pair[1]);
        let direction = (b.x - a.x).signum();
        let mut hits = vec![];
        for &(first, last) in previous {
            let v = orient(first);
            let w = orient(last);
            if v.x != w.x || v.x <= a.x.min(b.x) + 6. || v.x >= a.x.max(b.x) - 6. {
                continue;
            }
            if a.y > v.y.min(w.y) + 5. && a.y < v.y.max(w.y) - 5. {
                hits.push(v.x);
            }
        }
        sorted_unique(&mut hits);
        if direction < 0. {
            hits.reverse();
        }
        let mut last: Option<f64> = None;
        for x in hits {
            if last.is_some_and(|n| (n - x).abs() < 12.) {
                continue;
            }
            let before = orient(p(x - direction * 5., a.y));
            let control = orient(p(x, a.y - 9.));
            let after = orient(p(x + direction * 5., a.y));
            write!(
                text,
                " L {} {} Q {} {} {} {}",
                before.x, before.y, control.x, control.y, after.x, after.y
            )
            .unwrap();
            last = Some(x);
        }
        write!(text, " L {} {}", pair[1].x, pair[1].y).unwrap();
    }
    text
}

// The browser fills one reusable numeric input buffer per call. Results stay valid until the next call.
thread_local! {
    static INPUT: RefCell<Vec<f64>> = const {RefCell::new(Vec::new())};
    static NUMBERS: RefCell<Vec<f64>> = const {RefCell::new(Vec::new())};
    static PATH: RefCell<String> = const {RefCell::new(String::new())};
}
#[no_mangle]
pub extern "C" fn input_buffer(size: usize) -> *mut f64 {
    INPUT.with_borrow_mut(|v| {
        v.resize(size, 0.);
        v.as_mut_ptr()
    })
}
#[no_mangle]
pub extern "C" fn result_ptr() -> *const f64 {
    NUMBERS.with_borrow(|v| v.as_ptr())
}
#[no_mangle]
pub extern "C" fn path_ptr() -> *const u8 {
    PATH.with_borrow(|v| v.as_ptr())
}
fn point_result(pt: Point) {
    NUMBERS.with_borrow_mut(|v| {
        v.clear();
        v.extend([pt.x, pt.y]);
    });
}
#[no_mangle]
pub extern "C" fn nearest_port(x: f64, y: f64, w: f64, h: f64, px: f64, py: f64, contour: u8) {
    let (side, t) = Rect { x, y, w, h }.nearest(p(px, py), Contour::from_code(contour));
    point_result(p(side as u8 as f64, t));
}
#[no_mangle]
pub extern "C" fn port_point(x: f64, y: f64, w: f64, h: f64, side: usize, t: f64, contour: u8) {
    point_result(Rect { x, y, w, h }.on_contour(Side::ALL[side], t, Contour::from_code(contour)));
}
#[no_mangle]
pub extern "C" fn intersects(
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    ax: f64,
    ay: f64,
    bx: f64,
    by: f64,
) -> bool {
    Rect { x, y, w, h }.intersects(p(ax, ay), p(bx, by))
}
#[no_mangle]
pub extern "C" fn orthogonal_route(
    same: bool,
    lane: usize,
    from_contour: u8,
    to_contour: u8,
) -> usize {
    INPUT.with_borrow(|v| {
        let obstacles: Vec<_> = v[12..].chunks_exact(4).map(Rect::read).collect();
        let path = route(
            Attachment::read(v, from_contour),
            Attachment::read(&v[6..], to_contour),
            &obstacles,
            same,
            lane,
        );
        NUMBERS.with_borrow_mut(|out| {
            out.clear();
            out.extend(path.iter().flat_map(|p| [p.x, p.y]));
            out.len()
        })
    })
}
#[no_mangle]
pub extern "C" fn bridged_path(count: usize) -> usize {
    INPUT.with_borrow(|v| {
        let (line, segments) = v.split_at(count * 2);
        let points: Vec<_> = line.chunks_exact(2).map(|v| p(v[0], v[1])).collect();
        let previous: Vec<_> = segments
            .chunks_exact(4)
            .map(|v| (p(v[0], v[1]), p(v[2], v[3])))
            .collect();
        PATH.with_borrow_mut(|text| {
            *text = svg_path(&points, &previous);
            text.len()
        })
    })
}
