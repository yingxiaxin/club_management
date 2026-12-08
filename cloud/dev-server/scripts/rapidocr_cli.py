#!/usr/bin/env python3
"""本地 RapidOCR CLI：读图片路径，输出 JSON（供 Node 调用）。

Windows 上 Node spawn 管道默认常按系统代码页解码，中文会变成 U+FFFD，
导致管理端「未能解析出成员行」。因此：
1) 强制 stdout UTF-8；
2) 若传入第 2 个参数，把完整 JSON 以 UTF-8 写入该文件（Node 优先读文件）。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path


def _force_utf8_stdio() -> None:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8")
        except Exception:
            pass


def main() -> int:
    _force_utf8_stdio()
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "message": "usage: rapidocr_cli.py <image> [out.json]"}))
        return 2
    img = Path(sys.argv[1])
    out_file = Path(sys.argv[2]) if len(sys.argv) >= 3 else None
    if not img.is_file():
        print(json.dumps({"ok": False, "message": f"file not found: {img}"}))
        return 1
    try:
        from rapidocr_onnxruntime import RapidOCR
    except ImportError as err:
        print(json.dumps({"ok": False, "message": f"rapidocr_onnxruntime 未安装: {err}"}))
        return 1

    ocr = RapidOCR()
    result, elapse = ocr(str(img))
    items = []
    for entry in result or []:
        box, text, score = entry[0], entry[1], float(entry[2])
        xs = [float(p[0]) for p in box]
        ys = [float(p[1]) for p in box]
        items.append(
            {
                "text": str(text or "").strip(),
                "score": score,
                "x0": min(xs),
                "x1": max(xs),
                "y0": min(ys),
                "y1": max(ys),
                "cx": sum(xs) / len(xs),
                "cy": sum(ys) / len(ys),
            }
        )
    payload = {
        "ok": True,
        "provider": "rapidocr",
        "elapse": elapse,
        "items": items,
    }
    text = json.dumps(payload, ensure_ascii=False)
    if out_file is not None:
        out_file.write_text(text, encoding="utf-8")
    print(text, flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
