# Turns the pose drawings in docs/mascot/girl (pose-*.webp, Waymark-chan on white, drawn with Gemini) into the frames
# the mascot shows (WayChan.tsx):
#   <pose>.webp        the pose on a transparent background, with an off-white "sticker" edge for the dark theme
#   <pose>-blink.webp  the same with the eyes shut, shown for a moment to blink (not for poses whose eyes are already shut)
#   avatar.webp        the head, for the coach's small round picture
# The drawings come at different sizes (some full body, some cut at the knee), so each one is scaled and moved until
# its face has the same width and centre as every other: the frames then swap in place without a jump.
#   uv run --with opencv-python-headless --with numpy python docs/mascot/girl/poses.py docs/mascot/girl OUT_DIR

import cv2, numpy as np, sys, os
src, out = sys.argv[1], sys.argv[2]
os.makedirs(out, exist_ok=True)

FACE_W, FACE_C = 140, (512, 260)       # every face ends up this wide, centred here, on a 1024 square
STICKER = 8
EDGE = (233, 236, 240)                 # BGR, the app's off-white
POSES = {
    # name: (signature to erase: a box (x0, y0, x1, y1) in the drawing's own pixels, or None; eyes already shut)
    'idle': (None, False),
    'wave': ((425, 640, 495, 780), False),
    'think': ((405, 890, 475, 1024), False),
    'look': (None, False),
    'cheer': (None, True),
    'meh': (None, False),
    'go': (None, False),
    'worried': (None, False),
    'clap': (None, True),
    'thumbs': (None, False),
    'comfort': (None, False),
    'read': (None, False),
    'sleep': (None, True),
}
# white areas enclosed by the figure that are background, not skin: a point inside each, in the output frame
POCKETS = {k: [] for k in POSES}
# drawings whose face can't be measured (hands held up against the cheeks join the face's white area): drawn from the
# same picture as the named pose, at the same size and place, so they take its alignment
ALIGN_AS = {'worried': 'idle'}


def find_face(im):
    """The face: the largest white area enclosed by the outline in the upper part of the drawing."""
    white = (im.min(axis=2) > 225).astype(np.uint8)
    n, lab, st, _ = cv2.connectedComponentsWithStats(white, connectivity=4)
    edge = set(np.unique(lab[0, :])) | set(np.unique(lab[:, 0])) | set(np.unique(lab[:, -1]))
    best = None
    for i in range(1, n):
        x, y, w, h, a = st[i]
        if i in edge or a < 3000 or y > im.shape[0] * 0.45 or not 0.9 < w / h < 1.6: continue
        if best is None or a > st[best, 4]: best = i
    x, y, w, h, _ = st[best]
    return x, y, w, h


def erase_signature(im, box):
    """Light strokes written over the grey stocking inside `box`: painted over with the stocking around them."""
    x0, y0, x1, y1 = box
    roi = im[y0:y1, x0:x1]
    g = roi.astype(np.int16)
    stocking = ((g[..., 0] - g[..., 1] > 4) & (roi.min(axis=2) > 150) & (roi.max(axis=2) < 225)).astype(np.float32)
    near = cv2.blur(stocking, (15, 15))                      # how much of the neighbourhood is stocking
    light = (roi.min(axis=2) > 200) & (near > 0.55)
    m = cv2.dilate(light.astype(np.uint8) * 255, np.ones((3, 3), np.uint8))
    im[y0:y1, x0:x1] = cv2.inpaint(roi, m, 4, cv2.INPAINT_TELEA)
    return int((m > 0).sum())


def cut(im, pockets):
    """Alpha of the figure: everything but the white connected to the frame (and the listed pockets)."""
    H, W = im.shape[:2]
    white = (im.min(axis=2) > 232).astype(np.uint8)
    mask = np.zeros((H + 2, W + 2), np.uint8)
    seeds = [(x, 0) for x in range(0, W, 6)] + [(x, H - 1) for x in range(0, W, 6)] + \
            [(0, y) for y in range(0, H, 6)] + [(W - 1, y) for y in range(0, H, 6)] + list(pockets)
    for x, y in seeds:
        if white[y, x] and not mask[y + 1, x + 1]:
            cv2.floodFill(white, mask, (x, y), 1, 0, 0, 4 | cv2.FLOODFILL_MASK_ONLY | (1 << 8))
    fig = (mask[1:-1, 1:-1] == 0).astype(np.uint8) * 255
    n, lab, st, _ = cv2.connectedComponentsWithStats(fig)
    keep = np.zeros_like(fig)
    for i in range(1, n):
        if st[i, 4] > 300: keep[lab == i] = 255
    return keep


def sticker(rgb, a):
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * STICKER + 1, 2 * STICKER + 1))
    grown = cv2.GaussianBlur(cv2.dilate(a, k), (0, 0), 1.0)
    col = np.where(a[..., None] > 0, rgb, np.array(EDGE, np.uint8))
    return np.dstack([col, np.maximum(cv2.GaussianBlur(a, (0, 0), 0.7), grown)])


# Where the eyes are once a frame is aligned (the faces all have the same size and place): one box per eye, below the
# brows and clear of the bangs and the face's outline, so only the eye's own ink is painted out.
EYES = [(448, 233, 494, 262), (531, 229, 577, 258)]


def shut_eyes(im):
    """The eyes painted out and drawn again as closed lids, a downward curve across each."""
    out = im.copy()
    t = 4
    for (x0, y0, x1, y1) in EYES:
        roi = out[y0:y1, x0:x1]
        ink = (roi.min(axis=2) < 215).astype(np.uint8) * 255
        ys, xs = np.nonzero(roi.min(axis=2) < 120)
        out[y0:y1, x0:x1] = cv2.inpaint(roi, cv2.dilate(ink, np.ones((3, 3), np.uint8)), 3, cv2.INPAINT_TELEA)
        if not len(xs): continue
        cx0, cx1 = x0 + xs.min() + 2, x0 + xs.max() - 2
        cy = y0 + int(np.percentile(ys, 55))
        pts = np.array([(cx0, cy - 3), ((cx0 + cx1) // 2, cy + 4), (cx1, cy - 3)], np.int32)
        cv2.polylines(out, [pts], False, (18, 18, 20), t, cv2.LINE_AA)
    return out


ALIGNED = {}
for name, (sig, shut) in POSES.items():
    im = cv2.imread(f'{src}/pose-{name}.webp')
    if sig: print(name, 'signature px', erase_signature(im, sig))
    if name in ALIGN_AS:
        M = ALIGNED[ALIGN_AS[name]]
        s = float(M[0, 0])
    else:
        fx, fy, fw, fh = find_face(im)
        s = FACE_W / fw
        M = np.float32([[s, 0, FACE_C[0] - (fx + fw / 2) * s], [0, s, FACE_C[1] - (fy + fh / 2) * s]])
    ALIGNED[name] = M
    frame = cv2.warpAffine(im, M, (1024, 1024), flags=cv2.INTER_AREA if s < 1 else cv2.INTER_CUBIC,
                           borderMode=cv2.BORDER_CONSTANT, borderValue=(255, 255, 255))
    face = find_face(frame)
    a = cut(frame, POCKETS[name])
    cv2.imwrite(f'{out}/{name}.png', sticker(frame, a))
    if not shut:
        cv2.imwrite(f'{out}/{name}-blink.png', sticker(shut_eyes(frame), a))
    print(name, 'scale %.2f' % s, 'face', face)
    if name == 'idle':
        cx, cy = FACE_C; r = 175
        av = sticker(frame, a)[cy - r - 10:cy + r - 10, cx - r:cx + r]
        cv2.imwrite(f'{out}/avatar.png', cv2.resize(av, (256, 256), interpolation=cv2.INTER_AREA))
