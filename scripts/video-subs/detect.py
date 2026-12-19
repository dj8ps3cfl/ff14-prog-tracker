"""依畫面變化找出字卡（字幕）出現與消失的時間。

用法：python scripts/video-subs/detect.py data/<影片id>
需要 data/<影片id>/crops/c_%05d.png（字幕區域，每秒 FPS 張，由 ffmpeg 產生，見 README）。
輸出 data/<影片id>/segments.json，並把每段字幕的代表截圖存到 data/<影片id>/keyframes/。

字卡的字是白色填色＋綠、紅、藍、褐或紫色外框（依說話的角色），所以只看「白色且旁邊有這些外框色」的像素，
不受遊戲畫面背景變化影響。
"""
import json
import shutil
import sys
from pathlib import Path

import numpy as np
from PIL import Image

FPS = 5
MIN_PIXELS = 1000     # 少於這麼多像素視為沒有字幕（遊戲介面的白字通常只有幾百）
SAME_IOU = 0.55       # 前後兩張的文字遮罩重疊率高於這個值視為同一張字卡
LEFT_SKIP = 165       # 截圖寬 960 時，左邊這麼多像素是角色立繪
MERGE_GAP = 4         # 兩段相隔幾張以內可以合併
MERGE_IOU = 0.4
MIN_LEN = 2           # 至少持續幾張才算一段


def text_mask(path):
    a = np.asarray(Image.open(path).convert('RGB')).astype(np.int16)
    r, g, b = a[..., 0], a[..., 1], a[..., 2]
    # 外框顏色依說話的角色：ずんだもん是深綠，強調用紅色，其他解說角色是藍色、褐色、紫色
    green = (g > 80) & (g < 200) & (g - r > 50) & (g - b > 50)
    red = (r > 150) & (r - g > 100) & (r - b > 80)
    blue = (b > 150) & (b - r > 90) & (b - g > 70)
    brown = (r > 120) & (r < 190) & (r - b > 70) & (g - b > 30) & (r - g > 20) & (r - g < 75)
    purple = (r > 110) & (b > 150) & (r - g > 50) & (b - g > 80)
    outline = green | red | blue | brown | purple
    white = (r > 200) & (g > 200) & (b > 200)
    # 外框往外擴 3px，白色像素要落在外框附近才算是字
    near = outline.copy()
    for dy in range(-3, 4):
        for dx in range(-3, 4):
            near |= np.roll(np.roll(outline, dy, 0), dx, 1)
    m = white & near
    m[:, :LEFT_SKIP] = False  # 左下角的角色立繪也是綠＋白，排除
    return m


def iou(m1, m2):
    inter = (m1 & m2).sum()
    union = (m1 | m2).sum()
    return inter / union if union else 1.0


def main(video_dir):
    video_dir = Path(video_dir)
    frames = sorted((video_dir / 'crops').glob('c_*.png'))
    masks = [text_mask(f) for f in frames]
    has = [m.sum() >= MIN_PIXELS for m in masks]

    segments = []
    cur = None
    for i, m in enumerate(masks):
        if not has[i]:
            if cur:
                segments.append(cur)
                cur = None
            continue
        if cur and iou(masks[cur['ref']], m) >= SAME_IOU:
            cur['end'] = i
            # 字幕剛出現時可能還在淡入，改用像素最多的那張當代表
            if m.sum() > masks[cur['ref']].sum():
                cur['ref'] = i
            continue
        if cur:
            segments.append(cur)
        cur = {'start': i, 'end': i, 'ref': i}
    if cur:
        segments.append(cur)
    # 背景變化或字卡一部分被遮住時，同一張字卡可能被切成好幾段：前後相接又長得像就合併
    merged = []
    for s in segments:
        p = merged[-1] if merged else None
        if p and s['start'] - p['end'] <= MERGE_GAP and iou(masks[p['ref']], masks[s['ref']]) >= MERGE_IOU:
            p['end'] = s['end']
            if masks[s['ref']].sum() > masks[p['ref']].sum():
                p['ref'] = s['ref']
        else:
            merged.append(dict(s))
    segments = [s for s in merged if s['end'] - s['start'] + 1 >= MIN_LEN]

    kf = video_dir / 'keyframes'
    if kf.exists():
        shutil.rmtree(kf)
    kf.mkdir()
    out = []
    for n, s in enumerate(segments):
        start = round(s['start'] / FPS, 2)
        end = round((s['end'] + 1) / FPS, 2)
        name = f'{n:03d}_{start:06.1f}.png'
        shutil.copy(frames[s['ref']], kf / name)
        out.append({'start': start, 'end': end, 'keyframe': f'keyframes/{name}', 'refFrame': s['ref'] + 1})
    (video_dir / 'segments.json').write_text(json.dumps(out, ensure_ascii=False, indent=1), encoding='utf-8')
    print(f'{len(out)} segments')
    for s in out:
        print(s['start'], s['end'], s['keyframe'])


if __name__ == '__main__':
    main(sys.argv[1])
