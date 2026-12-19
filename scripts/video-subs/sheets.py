"""把 segments.json 的代表截圖拼成帶編號的總覽圖，方便一次辨識多段字卡。

用法：python scripts/video-subs/sheets.py data/<影片id> [每張幾段=12]
輸出 data/<影片id>/sheets/seg_XX.jpg；另外把字卡之間超過 2 秒的空檔各取一張中間的畫面，
拼成 sheets/gaps_XX.jpg，用來檢查有沒有漏抓的字卡。
"""
import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw

FPS = 5


def label(img, text):
    d = ImageDraw.Draw(img)
    d.rectangle((0, 0, 150, 20), fill=(0, 0, 0))
    d.text((4, 4), text, fill=(255, 255, 0))


def build(items, out_prefix, per):
    out_prefix.parent.mkdir(exist_ok=True)
    for old in out_prefix.parent.glob(out_prefix.name + '_*.jpg'):
        old.unlink()
    for n in range(0, len(items), per):
        chunk = items[n:n + per]
        w, h = Image.open(chunk[0][0]).size
        sheet = Image.new('RGB', (w, h * len(chunk)))
        for i, (path, text) in enumerate(chunk):
            im = Image.open(path).convert('RGB')
            label(im, text)
            sheet.paste(im, (0, i * h))
        sheet.save(f'{out_prefix}_{n // per:02d}.jpg', quality=85)


def main(video_dir, per=12):
    video_dir = Path(video_dir)
    segs = json.loads((video_dir / 'segments.json').read_text(encoding='utf-8'))
    items = [(video_dir / s['keyframe'], f"#{i} {s['start']:.1f}-{s['end']:.1f}") for i, s in enumerate(segs)]
    build(items, video_dir / 'sheets' / 'seg', per)

    crops = sorted((video_dir / 'crops').glob('c_*.png'))
    gaps = []
    prev_end = 0.0
    for s in segs + [{'start': len(crops) / FPS}]:
        if s['start'] - prev_end > 2:
            mid = (prev_end + s['start']) / 2
            idx = min(int(mid * FPS), len(crops) - 1)
            gaps.append((crops[idx], f'gap {prev_end:.1f}-{s["start"]:.1f}'))
        prev_end = s.get('end', prev_end)
    if gaps:
        build(gaps, video_dir / 'sheets' / 'gaps', per * 2)
    print(f'{len(segs)} segments, {len(gaps)} gaps')


if __name__ == '__main__':
    main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 12)
