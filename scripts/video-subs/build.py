"""把翻譯稿和字卡時間軸合成網頁用的 JSON，並更新影片清單。

用法：python scripts/video-subs/build.py <翻譯稿.json>
翻譯稿格式：
{
  "id": "<影片 id>", "title": "...", "titleJa": "...", "duty": "...", "order": 2,
  "sections": [{"start": 秒, "end": 秒, "ja": "...", "zh": "..."}],
  "captions": {"<segments.json 的編號>": {"ja": "...", "zh": "..."}, ...}
              或 [{"start": 秒, "end": 秒, "ja": "...", "zh": "..."}, ...]（定稿格式）,
  "extra": [{"start": 秒, "end": 秒, "ja": "...", "zh": "..."}],   # 偵測不到、手動補的字卡
  "glossary": [{"ja": "...", "zh": "..."}]
}
字卡時間取自 data/<影片 id>/segments.json；輸出 docs/data/guides/<影片 id>.json。
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT_DIR = ROOT / 'docs' / 'data' / 'guides'


def main(src):
    t = json.loads(Path(src).read_text(encoding='utf-8'))
    vid = t['id']
    caps = []
    if isinstance(t['captions'], list):
        # 已經帶時間的字卡（定稿後改成這種格式，重新偵測 segments.json 也不會對錯段）
        caps = [dict(c) for c in t['captions']]
    else:
        segs = json.loads((ROOT / 'data' / vid / 'segments.json').read_text(encoding='utf-8'))
        for k, c in t['captions'].items():
            s = segs[int(k)]
            caps.append({'start': s['start'], 'end': s['end'], 'ja': c['ja'], 'zh': c['zh']})
    caps += t.get('extra', [])
    caps.sort(key=lambda c: c['start'])
    info = json.loads((ROOT / 'data' / vid / 'video.info.json').read_text(encoding='utf-8'))
    out = {
        'id': vid, 'title': t['title'], 'titleJa': t.get('titleJa', info.get('title')), 'duty': t.get('duty'),
        'duration': info.get('duration'), 'sections': t.get('sections', []), 'captions': caps,
        'glossary': t.get('glossary', []),
    }
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    (OUT_DIR / f'{vid}.json').write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')

    index_path = OUT_DIR / 'index.json'
    index = json.loads(index_path.read_text(encoding='utf-8')) if index_path.exists() else {'videos': []}
    videos = [v for v in index['videos'] if v['id'] != vid]
    videos.append({'id': vid, 'title': t['title'], 'titleJa': out['titleJa'], 'duty': t.get('duty'), 'order': t.get('order', 99)})
    videos.sort(key=lambda v: v.get('order', 99))
    index['videos'] = videos
    index_path.write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'{vid}: {len(caps)} captions, {len(out["sections"])} sections')


if __name__ == '__main__':
    main(sys.argv[1])
