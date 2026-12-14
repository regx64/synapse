// Korean particles after names (extensions/synapse-collab/src/ui/josa.ts; the webviews' copy is in media/ui/kit.js).
import assert from "node:assert/strict";
import * as fs from "node:fs";
import test from "node:test";
import { josa } from "../../extensions/synapse-collab/src/ui/josa.ts";

test("particles follow the name's last sound", () => {
  assert.equal(josa("Zeta이(가) Alpha을(를) 검토했습니다"), "Zeta가 Alpha를 검토했습니다");
  assert.equal(josa("Mail이(가) 왔고 Team은(는) 셋"), "Mail이 왔고 Team은 셋");
  assert.equal(josa("작업 t-1을(를) 만들었습니다"), "작업 t-1을 만들었습니다");
  assert.equal(josa("t-2을(를) 시작"), "t-2를 시작");
  assert.equal(josa("민수와(과) 지혜와(과)"), "민수와 지혜와");
  assert.equal(josa("서울으로(로) 집으로(로) 길으로(로)"), "서울로 집으로 길로");
});

test("text it cannot read keeps both forms", () => {
  assert.equal(josa('"설정"을(를) 바꿉니다'), '"설정"을(를) 바꿉니다');
});

test("the webviews use the same rule", () => {
  const kit = fs.readFileSync(new URL("../../extensions/synapse-collab/media/ui/kit.js", import.meta.url), "utf8");
  assert.match(kit, /0: "y", 1: "l", 2: "", 3: "y", 4: "", 5: "", 6: "y", 7: "l", 8: "l", 9: ""/);
  assert.match(kit, /\/\[lL\]\/\.test\(ch\) \? "l" : \/\[mnMN\]\/\.test\(ch\) \? "y" : ""/);
});
