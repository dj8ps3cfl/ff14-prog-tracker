"""把左上角機制標題區（tl/t_%04d.png，每秒 2 張）每隔 STEP 張拼成一張總覽圖，用來找機制標題出現的時間。

用法：python scripts/video-subs/tlsheet.py data/<影片id> [STEP=4]
輸出 data/<影片id>/sheets/tl_XX.jpg
"""
import sys
from pathlib import Path

from PIL import Image, ImageDraw

COLS, ROWS = 10, 24


def main(video_dir, step=4):
    video_dir = Path(video_dir)
    fs = sorted((video_dir / 'tl').glob('t_*.png'))[::step]
    out = video_dir / 'sheets'
    out.mkdir(exist_ok=True)
    for old in out.glob('tl_*.jpg'):
        old.unlink()
    w, h = Image.open(fs[0]).size
    per = COLS * ROWS
    for n in range(0, len(fs), per):
        chunk = fs[n:n + per]
        sheet = Image.new('RGB', (w * COLS, h * ((len(chunk) + COLS - 1) // COLS)))
        for i, f in enumerate(chunk):
            x, y = (i % COLS) * w, (i // COLS) * h
            sheet.paste(Image.open(f), (x, y))
            t = (int(f.stem[2:]) - 1) / 2
            d = ImageDraw.Draw(sheet)
            d.rectangle((x + w - 44, y, x + w, y + 12), fill=(0, 0, 0))
            d.text((x + w - 42, y + 1), f'{int(t // 60)}:{int(t % 60):02d}', fill=(255, 255, 0))
        sheet.save(out / f'tl_{n // per:02d}.jpg', quality=80)


if __name__ == '__main__':
    main(sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 4)
