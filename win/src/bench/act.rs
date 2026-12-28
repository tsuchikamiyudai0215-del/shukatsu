//! 手順の1つずつを行う係。
use super::Bench;
use crate::gfx;
use std::time::Instant;

impl Bench {
    /// 手順：click=選び方 / hover=選び方 / down=選び方 / up= / wheel=送る量 / type=文字 / key=キーの名前 / js=コード / wait=ミリ秒 / tap=選び方 / tick=ミリ秒 / trace=出力:ミリ秒 / shot=出力.png / until=式（本当になるまで待つ） / drag=選び方:引く量（横 または 横,縦） / seen=0か1（最小化・戻す） / file=場所（次のファイルの窓の答え） / notes=（出た通知を書き出す） / show=会社の id（通知を押した） / dump=出力.txt:選び方 / ask=式
    pub(super) fn script(&mut self, steps: &[String]) {
        self.run(700);
        for st in steps { self.act(st); }
    }
    /// ほかのプログラムから1行ずつ手順を受け取る。待っているあいだも、窓を開いているときと同じように動き続ける
    pub(super) fn listen(&mut self) {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || for l in std::io::stdin().lines().map_while(Result::ok) { if tx.send(l).is_err() { return; } });
        loop {
            match rx.try_recv() {
                Ok(l) => self.act(&l),
                Err(std::sync::mpsc::TryRecvError::Empty) => self.run(8),
                Err(_) => return,
            }
        }
    }
    fn act(&mut self, st: &str) {
        let (k, v) = st.split_once('=').unwrap_or((st, ""));
        let v = v.replace("\\n", "\n");
        let v = v.as_str();
        match k {
            "click" | "hover" | "down" => {
                let (x, y) = self.find(v);
                self.core.moved(x, y);
                if k != "hover" { self.core.press(1); }
                if k == "click" { self.run(40); self.core.release(); }
                self.run(if k == "down" { 160 } else { 700 });
            }
            // 押して、待たずに離す。すべる途中のコマを撮るときに使う
            "tap" => {
                let (x, y) = self.find(v);
                self.core.moved(x, y);
                self.tick(30);
                self.core.press(1);
                self.tick(30);
                self.core.release();
            }
            "press" => self.core.press(1),
            "release" => self.core.release(),
            "tick" => self.tick(v.parse().unwrap_or(0)),
            "trace" => {
                // 1コマごとの文字の置き場所を書き出す。文字が揺れていないかを数字で調べるため
                let (file, ms) = v.rsplit_once(':').expect("trace=出力:ミリ秒");
                let mut out = String::new();
                for n in 0..ms.parse::<u32>().unwrap_or(500) * 120 / 1000 {
                    self.tick(9);
                    let p = &mut *self.core.page.borrow_mut();
                    p.paint(&mut self.scene);
                    for t in self.scene.texts.iter().filter(|t| t.icon.is_none()) {
                        let words: String = p.texts.labels[t.id].buf.lines.iter().map(|l| l.text()).collect();
                        out += &format!("{n}\t{words}\t{:.3}\t{:.3}\t{:.4}\t{:.3}\n", t.x, t.y, t.scale, t.color[3]);
                    }
                }
                std::fs::write(file, out).expect("書き出せません");
            }
            "move" => { let p: Vec<f32> = v.split(',').filter_map(|x| x.parse().ok()).collect(); self.core.moved(p[0], p[1]); self.run(60); }
            "up" => { self.core.release(); self.run(500); }
            "wheel" => { self.core.wheel(0.0, v.parse().unwrap_or(0.0), false); self.run(700); }
            "type" => { self.core.insert(v); self.run(300); }
            "ime" => { self.core.compose(v.into(), Some((0, v.len()))); self.run(60); }
            // Control+ を頭に付けると、押しながらになる
            "key" => { let (ctrl, v) = v.strip_prefix("Control+").map_or((false, v), |k| (true, k)); self.core.keys(ctrl, false, false); self.core.key(true, v, None, false); self.core.key(false, v, None, false); self.core.keys(false, false, false); self.run(500); }
            "js" => { self.core.js.eval(v, "手順"); self.run(600); }
            // 式が本当になるまで待つ。30秒たってもならなければ、そう書き出して先へ進む
            "until" => {
                let t = Instant::now();
                while self.core.js.ask(&format!("String(!!({v}))")) != "true" {
                    if t.elapsed().as_secs() >= 30 { println!("来ない：{v}"); break; }
                    self.run(10);
                }
            }
            // つまんで右へ引く
            "drag" => {
                let (sel, by) = v.rsplit_once(':').expect("drag=選び方:引く量");
                let (dx, dy) = by.split_once(',').unwrap_or((by, "0"));
                let ((x, y), dx, dy) = (self.find(sel), dx.parse::<f32>().unwrap_or(0.0), dy.parse::<f32>().unwrap_or(0.0));
                self.core.moved(x, y);
                self.core.press(1);
                for i in 1..=20 { self.core.moved(x + dx * i as f32 / 20.0, y + dy * i as f32 / 20.0); self.run(16); }
                self.core.release();
                self.run(700);
            }
            // 出た通知を書き出す（1つを1行）
            "notes" => println!("{}", serde_json::json!(self.core.notes.drain(..).map(|n| [n.key, n.company, n.title, n.body]).collect::<Vec<_>>())),
            // 通知を押したことにする
            "show" => { self.core.show(v); self.run(700); }
            // 次に開くファイルの窓で、この場所を選んだことにする
            "file" => self.core.answer(v.into()),
            // 最小化した（0）・戻した（1）
            "seen" => { self.core.visible(v == "1"); self.run(300); }
            "wait" => self.run(v.parse().unwrap_or(0)),
            "ask" => println!("{}", self.core.js.ask(v)),
            "shot" => { self.draw(); self.gfx.save(&self.tex, v); }
            "steps" => { self.draw(); for s in &self.scene.steps { println!("{}", match s { gfx::Step::Draw { shapes, pics, texts } => format!("四角 {} 画像 {} 文字 {}", shapes.len(), pics.len(), texts.len()), gfx::Step::Glass(r) => format!("ガラス {}", r.len()), gfx::Step::Lens { .. } => "つまみ".into(), gfx::Step::Hold(_) => "控え".into(), gfx::Step::Haze(_) => "ぼけ".into() }); } }
            "dump" => {
                let (file, sels) = v.rsplit_once(':').unwrap_or((v, "#app"));
                let mut out = String::new();
                let p = self.core.page.borrow();
                for s in sels.split(',') {
                    let id: u32 = self.core.js.ask(&format!("(()=>{{const e=document.querySelector({s:?});return e?e._id:0}})()")).parse().unwrap_or(0);
                    p.dump(id, "", &mut out);
                }
                std::fs::write(file, out).expect("書き出せません");
            }
            _ => eprintln!("知らない手順：{st}"),
        }
        for e in self.core.js.errors.borrow_mut().drain(..) { eprintln!("画面のコードの失敗：{e}"); }
    }
}
