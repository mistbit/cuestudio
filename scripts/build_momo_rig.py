#!/usr/bin/env python3
"""
Build Momo's pixel-locked 2.5D layered animation rig from reference stills.

Outputs into `explainer_studio/public/characters/momo/rig/`:
  - bg_studio.jpg       (1920x1080 clean empty sunlit studio)
  - fg_laptop.png       (cropped RGBA foreground laptop screen lid)
  - body_base.png       (cropped RGBA torso + resting hands, neck extended under chin)
  - body_excited.png    (cropped RGBA torso + raised pointing hand, neck extended)
  - body_think.png      (cropped RGBA torso + raised arm, neck extended)
  - think_hand.png      (cropped RGBA chin-touching fingers overlay for think pose)
  - head_base.png       (cropped RGBA full head + bob hair + glasses + chin)
  - mouth_o.png         (cropped soft-feathered RGBA mouth patch)
  - mouth_open.png      (cropped soft-feathered RGBA mouth patch)
  - mouth_wide.png      (cropped soft-feathered RGBA mouth patch)
  - eyes_half.png       (cropped soft-feathered RGBA eyes+brows patch)
  - eyes_closed.png     (cropped soft-feathered RGBA eyes+brows patch)
  - rig.json            (exact pixel bounds & articulation pivots)
"""
from __future__ import annotations

import json
import os
from pathlib import Path
import cv2
import numpy as np
from PIL import Image

REPO = Path(__file__).resolve().parent.parent
MOMO_DIR = REPO / "explainer_studio/public/characters/momo"
RIG_DIR = MOMO_DIR / "rig"
ART_DIR = Path(os.environ.get("MOMO_RIG_SRC_DIR", str(REPO / ".cache/momo_rig_src")))
SCRATCH = Path(os.environ.get("MOMO_RIG_QA_DIR", str(REPO / ".cache/momo_rig_qa")))

W, H = 1920, 1080


def load_1080(path: Path) -> np.ndarray:
    im = cv2.imread(str(path), cv2.IMREAD_COLOR)
    if im is None:
        raise FileNotFoundError(path)
    if im.shape[:2] != (H, W):
        im = cv2.resize(im, (W, H), interpolation=cv2.INTER_LANCZOS4)
    return im


def align_ecc(ref_gray: np.ndarray, img: np.ndarray, mask: np.ndarray, label: str) -> np.ndarray:
    g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY).astype(np.float32)
    warp = np.eye(2, 3, dtype=np.float32)
    criteria = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 180, 1e-6)
    cc, warp = cv2.findTransformECC(ref_gray, g, warp, cv2.MOTION_AFFINE, criteria, mask, 5)
    aligned = cv2.warpAffine(
        img,
        warp,
        (W, H),
        flags=cv2.INTER_LANCZOS4 + cv2.WARP_INVERSE_MAP,
        borderMode=cv2.BORDER_REPLICATE,
    )
    print(f"[ECC] {label:20s}: cc={cc:.5f} dx={warp[0,2]:+.2f} dy={warp[1,2]:+.2f}")
    return aligned


def match_color_on_mask(src: np.ndarray, ref: np.ndarray, mask: np.ndarray) -> np.ndarray:
    """Linearly match per-channel mean/std of src to ref on boolean mask pixels."""
    out = src.astype(np.float32).copy()
    m = mask > 0
    if np.count_nonzero(m) < 50:
        return src
    for c in range(3):
        s_vals = src[:, :, c][m].astype(np.float32)
        r_vals = ref[:, :, c][m].astype(np.float32)
        s_mean, s_std = float(s_vals.mean()), max(1.0, float(s_vals.std()))
        r_mean, r_std = float(r_vals.mean()), max(1.0, float(r_vals.std()))
        # Clamp gain conservatively so we only remove tiny exposure drift
        gain = float(np.clip(r_std / s_std, 0.92, 1.08))
        out[:, :, c] = (out[:, :, c] - s_mean) * gain + r_mean
    return np.clip(out, 0, 255).astype(np.uint8)


def lab_diff(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    la = cv2.cvtColor(a, cv2.COLOR_BGR2LAB).astype(np.float32)
    lb = cv2.cvtColor(b, cv2.COLOR_BGR2LAB).astype(np.float32)
    # Weight chroma a bit more so cream sweater vs wooden chair separates better
    diff = np.sqrt(
        (la[:, :, 0] - lb[:, :, 0]) ** 2
        + 1.6 * (la[:, :, 1] - lb[:, :, 1]) ** 2
        + 1.6 * (la[:, :, 2] - lb[:, :, 2]) ** 2
    )
    return diff


def poly_mask(pts: list[tuple[int, int]], shape=(H, W)) -> np.ndarray:
    m = np.zeros(shape, dtype=np.uint8)
    arr = np.array(pts, dtype=np.int32).reshape((-1, 1, 2))
    cv2.fillPoly(m, [arr], 255)
    return m


def extract_laptop_lid_mask(bg: np.ndarray) -> np.ndarray:
    """
    Extract crisp silver laptop lid polygon from bg_studio.jpg.
    Only the region overlapping Momo's right sleeve + full lid for clean parallax.
    """
    # Exact outer lid vertices verified from grid_desk_laptop.jpg:
    # Top-left rounded corner around (257, 706), top-right rounded corner around (575, 745)
    # Right edge runs straight down from (583, 756) to hinge (661, 1028)
    # Bottom edge runs straight from (345, 962) to (654, 1044)
    # Let's refine using GrabCut initialized with tight inner/outer silver lid polygons!
    outer = poly_mask([
        (246, 696), (586, 738), (595, 754), (671, 1034), (655, 1052), (336, 970)
    ])
    inner = poly_mask([
        (268, 718), (566, 754), (576, 768), (651, 1026), (644, 1034), (355, 954)
    ])
    gc_mask = np.full((H, W), cv2.GC_BGD, dtype=np.uint8)
    gc_mask[outer > 0] = cv2.GC_PR_BGD
    # Edge band between inner and outer is probable foreground
    band = cv2.dilate(inner, np.ones((21, 21), np.uint8)) & outer
    gc_mask[band > 0] = cv2.GC_PR_FGD
    gc_mask[inner > 0] = cv2.GC_FGD

    # Run GrabCut on cropped ROI for speed & sharpness
    x1, y1, x2, y2 = 230, 685, 690, 1065
    roi_img = bg[y1:y2, x1:x2]
    roi_gc = gc_mask[y1:y2, x1:x2].copy()
    bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
    cv2.grabCut(roi_img, roi_gc, None, bgd, fgd, 5, cv2.GC_INIT_WITH_MASK)

    bin_m = np.where((roi_gc == cv2.GC_FGD) | (roi_gc == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
    # Keep largest connected component & fill any small holes
    num, labels, stats, _ = cv2.connectedComponentsWithStats(bin_m)
    if num > 1:
        best = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        bin_m = np.where(labels == best, 255, 0).astype(np.uint8)
    # Slight smooth for clean 1px anti-aliased edge
    alpha_roi = cv2.GaussianBlur(bin_m, (3, 3), 0.7)
    full = np.zeros((H, W), dtype=np.uint8)
    full[y1:y2, x1:x2] = alpha_roi
    return full


def extract_character_mask(img: np.ndarray, bg: np.ndarray, pose: str) -> np.ndarray:
    """
    Extract razor-sharp full character alpha (head + body + arms) for pose in {'base','excited','think'}.
    Uses Lab difference against bg_studio + GrabCut with pose-aware priors.
    """
    diff = lab_diff(img, bg)
    # Restrict search ROI around Momo
    x1, y1, x2, y2 = 540, 80, 1200, 990

    # Definite background outside character envelope
    gc = np.full((H, W), cv2.GC_BGD, dtype=np.uint8)

    if pose == "base":
        allowed = poly_mask([
            (690, 96), (1058, 96), (1065, 498), (1126, 565), (1124, 956),
            (650, 958), (582, 855), (586, 735), (642, 565), (710, 495), (690, 350)
        ])
        sure_fg_poly = poly_mask([
            (745, 165), (995, 165), (1015, 435), (960, 480),
            (1060, 565), (1068, 885), (890, 915), (715, 905),
            (695, 865), (655, 860), (635, 730), (690, 560), (770, 490)
        ])
    elif pose == "excited":
        allowed = poly_mask([
            (690, 96), (1058, 96), (1065, 440), (1145, 392), (1174, 412), (1152, 565),
            (1130, 946), (638, 912), (582, 845), (586, 735), (642, 565), (710, 495), (690, 350)
        ])
        sure_fg_poly = poly_mask([
            (745, 165), (995, 165), (1015, 435), (960, 480),
            (1030, 540), (1040, 880), (660, 875), (640, 730), (690, 560), (770, 490)
        ])
    else:  # think
        allowed = poly_mask([
            (690, 96), (1058, 96), (1065, 498), (1126, 565), (1124, 948),
            (638, 912), (582, 845), (586, 735), (642, 565), (710, 495), (690, 350)
        ])
        sure_fg_poly = poly_mask([
            (745, 165), (995, 165), (1015, 435), (960, 480),
            (1058, 565), (1055, 885), (660, 875), (640, 730), (690, 560), (770, 490)
        ])

    gc[allowed > 0] = cv2.GC_PR_BGD
    # Strong difference pixels inside allowed region -> probable / definite foreground
    gc[(allowed > 0) & (diff > 15.0)] = cv2.GC_PR_FGD
    gc[(allowed > 0) & (diff > 28.0)] = cv2.GC_FGD
    # Inner core of torso/head is ALWAYS foreground (prevents chair-back color match holes!)
    gc[sure_fg_poly > 0] = cv2.GC_FGD

    # Strip warm brown bookshelf & desk wood pixels along the outer perimeter of allowed region
    hsv_img = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    # Left bookshelf zone (outside cream sweater): dark/saturated wood brown where diff isn't huge
    left_shelf_zone = poly_mask([(560, 470), (775, 470), (665, 760), (560, 760)])
    # Cream sweater is bright (V > 188, low saturation S < 75); dark brown bookshelf wood is V < 175 or S > 82
    shelf_wood = (left_shelf_zone > 0) & ((hsv_img[:, :, 2] < 172) | (hsv_img[:, :, 1] > 85)) & (diff < 32.0)
    gc[shelf_wood] = cv2.GC_BGD

    # Upper corners around head/hair (x=675..755 or x=995..1075, y=95..235): beige wall/bookshelf is bright (V > 135), hair is dark!
    head_corners = poly_mask([(670, 90), (775, 90), (730, 250), (670, 250)]) | poly_mask([(985, 90), (1080, 90), (1080, 250), (1025, 250)])
    gc[(head_corners > 0) & (hsv_img[:, :, 2] > 130)] = cv2.GC_BGD

    # Explicitly mark chair back wood on viewer's right (x > 1106, y > 665) as sure BG
    chair_bg = np.zeros((H, W), dtype=np.uint8)
    chair_bg[665:980, 1106:1200] = 255
    gc[chair_bg > 0] = cv2.GC_BGD

    # Mark desk wood & laptop keyboard cleanly below Momo's silhouette as sure BG!
    # In excited & think, desk top edge line runs straight from (580, 882) to (1120, 944)
    if pose in ("excited", "think"):
        below_desk = poly_mask([
            (550, 876), (1150, 938), (1150, 1000), (550, 1000)
        ])
        # Desk wood is warm saturated brown (S > 75, V < 185); cream sweater is bright low-sat (V > 180, S < 70)
        desk_wood = (below_desk > 0) & ((hsv_img[:, :, 1] > 72) | (hsv_img[:, :, 2] < 175))
        gc[desk_wood] = cv2.GC_BGD
        far_below = poly_mask([
            (550, 892), (1150, 954), (1150, 1000), (550, 1000)
        ])
        gc[far_below > 0] = cv2.GC_BGD
    else:
        # In base pose, remove brown desk strip below forearm & silver laptop keyboard below hand!
        below_base = poly_mask([
            (550, 934), (1150, 950), (1150, 1000), (550, 1000)
        ])
        desk_wood_b = (below_base > 0) & (hsv_img[:, :, 1] > 78) & (hsv_img[:, :, 2] < 175)
        gc[desk_wood_b] = cv2.GC_BGD
        # Clean silver laptop keyboard triangle below her right hand (x=640..780, y=918..968)
        kb_strip = poly_mask([(635, 916), (765, 948), (765, 975), (635, 975)])
        gc[(kb_strip > 0) & (diff < 22.0)] = cv2.GC_BGD
        far_below = poly_mask([
            (550, 958), (1150, 964), (1150, 1000), (550, 1000)
        ])
        gc[far_below > 0] = cv2.GC_BGD

    # Mark laptop lid interior as sure BG so Momo's body cuts cleanly behind laptop lid
    laptop_lid = poly_mask([
        (250, 700), (576, 742), (656, 1036), (340, 965)
    ])
    gc[laptop_lid > 0] = cv2.GC_BGD

    # For excited pose, explicitly mark the wall triangle between hair & raised finger as PR_BGD where diff is tiny
    if pose == "excited":
        gap = poly_mask([(1020, 380), (1095, 380), (1045, 510), (1010, 480)])
        gc[(gap > 0) & (diff < 12.0)] = cv2.GC_BGD

    # Run GrabCut on ROI
    roi_img = img[y1:y2, x1:x2]
    roi_gc = gc[y1:y2, x1:x2].copy()
    bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
    cv2.grabCut(roi_img, roi_gc, None, bgd, fgd, 6, cv2.GC_INIT_WITH_MASK)

    bin_m = np.where((roi_gc == cv2.GC_FGD) | (roi_gc == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)

    # Keep largest connected component
    num, labels, stats, _ = cv2.connectedComponentsWithStats(bin_m)
    if num > 1:
        best = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        bin_m = np.where(labels == best, 255, 0).astype(np.uint8)

    # Fill tiny interior pinholes inside character silhouette (excluding large exterior holes like excited arm gap)
    inv = 255 - bin_m
    h_num, h_labels, h_stats, _ = cv2.connectedComponentsWithStats(inv)
    for idx in range(1, h_num):
        area = h_stats[idx, cv2.CC_STAT_AREA]
        # Only fill small interior pinholes (< 1800 px^2) that don't touch ROI border
        x, y, w, h, _ = h_stats[idx]
        touches_border = (x == 0 or y == 0 or x + w >= bin_m.shape[1] or y + h >= bin_m.shape[0])
        if not touches_border and area < 1800:
            bin_m[h_labels == idx] = 255

    # Clean 1px morphological close + smooth anti-aliased edge
    bin_m = cv2.morphologyEx(bin_m, cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))
    alpha_roi = cv2.GaussianBlur(bin_m, (3, 3), 0.75)

    full = np.zeros((H, W), dtype=np.uint8)
    full[y1:y2, x1:x2] = alpha_roi
    return full


def extract_head_mask(base_img: np.ndarray, char_alpha: np.ndarray) -> np.ndarray:
    """
    Split Momo's head (hair + face + glasses + ears + chin down to chin lineart) cleanly
    from her neck + white shirt collar + cream sweater.
    """
    # Crop ROI covering head + upper collar (640..1080, 95..560)
    x1, y1, x2, y2 = 640, 95, 1080, 560
    roi = base_img[y1:y2, x1:x2]
    char_roi = char_alpha[y1:y2, x1:x2]

    # Build precise head vs body GrabCut trimap using exact chin + bob hair coordinates
    # verified from grid_chin_neck.jpg!
    gc = np.full((H, W), cv2.GC_BGD, dtype=np.uint8)

    # Definitely inside head (upper hair, face, eyes, ears, chin center)
    sure_head = poly_mask([
        (730, 145), (1000, 145), (1022, 340), (1010, 445),
        (965, 455), (945, 392), (918, 430), (885, 454),
        (854, 466), (820, 444), (788, 415), (765, 450),
        (728, 445), (710, 320)
    ])
    # Probable head includes outer hair tips down to y=506
    prob_head = poly_mask([
        (670, 96), (1065, 96), (1065, 506), (924, 504),
        (922, 446), (885, 466), (854, 475), (822, 468),
        (816, 496), (785, 506), (685, 506)
    ])
    # Definitely NOT head: neck below chin + white collar + sweater shoulders!
    sure_body = poly_mask([
        (640, 512), (1080, 512), (1080, 560), (640, 560)
    ])
    sure_neck = poly_mask([
        (824, 476), (854, 480), (886, 470), (920, 452),
        (925, 518), (820, 518)
    ])
    # Also mark clearly visible cream sweater shoulders outside hair tips as sure BG
    sure_left_shoulder = poly_mask([(650, 496), (740, 496), (780, 515), (650, 555)])
    sure_right_shoulder = poly_mask([(975, 496), (1075, 496), (1075, 555), (960, 515)])

    # Hair tips are dark charcoal/black (V < 105 in HSV), while collar/sweater are bright (> 175)!
    hsv = cv2.cvtColor(base_img, cv2.COLOR_BGR2HSV)
    dark_hair = (hsv[:, :, 2] < 120) & (char_alpha > 128)

    gc[prob_head > 0] = cv2.GC_PR_BGD
    gc[(prob_head > 0) & (char_alpha > 128)] = cv2.GC_PR_FGD
    gc[(prob_head > 0) & dark_hair] = cv2.GC_FGD
    gc[sure_head > 0] = cv2.GC_FGD
    gc[sure_body > 0] = cv2.GC_BGD
    gc[sure_neck > 0] = cv2.GC_BGD
    gc[sure_left_shoulder > 0] = cv2.GC_BGD
    gc[sure_right_shoulder > 0] = cv2.GC_BGD
    gc[char_alpha < 64] = cv2.GC_BGD

    roi_gc = gc[y1:y2, x1:x2].copy()
    bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
    cv2.grabCut(roi, roi_gc, None, bgd, fgd, 5, cv2.GC_INIT_WITH_MASK)

    bin_h = np.where((roi_gc == cv2.GC_FGD) | (roi_gc == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
    # Keep largest component
    num, labels, stats, _ = cv2.connectedComponentsWithStats(bin_h)
    if num > 1:
        best = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        bin_h = np.where(labels == best, 255, 0).astype(np.uint8)

    # Intersect smoothly with char_alpha so outer hair silhouette matches body/char anti-aliasing!
    head_soft = cv2.GaussianBlur(bin_h, (3, 3), 0.7)
    head_soft = np.minimum(head_soft, char_roi)

    full = np.zeros((H, W), dtype=np.uint8)
    full[y1:y2, x1:x2] = head_soft
    return full


def build_clean_body_layer(
    img: np.ndarray,
    base_img: np.ndarray,
    char_alpha: np.ndarray,
    head_alpha: np.ndarray,
    pose: str,
) -> tuple[np.ndarray, np.ndarray]:
    """
    Build clean body RGBA layer (BGR + alpha):
      1. Remove head & overlapping bob hair tips cleanly (zero ghost hair when head rotates!)
      2. Inpaint small collar/sweater regions that were covered by bob hair tips
      3. Extend the neck cylinder cleanly upward underneath the chin (to y=432) so
         head rotation/nod NEVER exposes a gap!
    """
    bgr = img.copy()
    # Body mask starts from full character minus head
    body_bin = ((char_alpha > 100) & (head_alpha < 128)).astype(np.uint8) * 255

    # Remove any small disconnected speckles left above y=475 (except raised hand in excited & fingers in think!)
    if pose == "base":
        body_bin[:462, :] = 0
    elif pose == "excited":
        # Keep raised hand on x > 1015
        body_bin[:462, :1010] = 0
    else:  # think
        body_bin[:458, :] = 0

    # Keep largest connected component (torso + arms + neck)
    num, labels, stats, _ = cv2.connectedComponentsWithStats(body_bin)
    if num > 1:
        best = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        body_bin = np.where(labels == best, 255, 0).astype(np.uint8)

    # 1) Extend neck cleanly UP underneath chin (x = 830..922, y = 430..480)
    # Always sample exact real neck skin color from base_img's upper neck (x=848..896, y=480..496)
    neck_sample = base_img[480:496, 848:896]
    neck_bgr = np.median(neck_sample.reshape(-1, 3), axis=0).astype(np.float32)
    outline_bgr = np.array([62, 68, 92], dtype=np.float32)

    # Define neck extension trapezoid tucked safely BEHIND head_base.png
    neck_ext = poly_mask([
        (834, 434), (924, 434), (926, 488), (830, 488)
    ])
    # Fill neck extension ONLY where body_bin is 0 (don't overwrite actual collar/neck/think hand!)
    fill_neck = (neck_ext > 0) & (body_bin == 0)
    # Paint smooth vertical shadow gradient (slightly darker higher up under chin)
    yy, xx = np.mgrid[0:H, 0:W]
    grad = np.clip((yy - 434.0) / 50.0, 0.0, 1.0)  # 0 at top (y=434), 1 at bottom (y=484)
    for c in range(3):
        shaded = neck_bgr[c] * (0.86 + 0.14 * grad)
        bgr[:, :, c] = np.where(fill_neck, np.clip(shaded, 0, 255).astype(np.uint8), bgr[:, :, c])
    # Add subtle neck side contour lines along x=835 and x=924 so neck edge looks hand-drawn even at max head tilt
    cv2.line(bgr, (836, 436), (835, 484), tuple(int(v) for v in outline_bgr), 2, cv2.LINE_AA)
    cv2.line(bgr, (923, 436), (924, 484), tuple(int(v) for v in outline_bgr), 2, cv2.LINE_AA)
    body_bin[fill_neck] = 255

    # 2) Inpaint any dark bob-hair halo pixels sitting right along the upper collar/shoulder cut line
    # Where head_alpha overlapped shoulder/collar (dilated head border intersecting body_bin)
    head_dil = cv2.dilate((head_alpha > 40).astype(np.uint8) * 255, np.ones((9, 9), np.uint8))
    hsv = cv2.cvtColor(bgr, cv2.COLOR_BGR2HSV)
    # Dark stray hair-edge pixels right on the body shoulder/collar seam (y=460..515, x=710..1030)
    seam_band = np.zeros((H, W), dtype=np.uint8)
    seam_band[460:516, 710:1035] = 255
    stray_hair = (seam_band > 0) & (head_dil > 0) & (body_bin > 0) & (hsv[:, :, 2] < 135)
    # Don't touch think hand outline!
    if pose == "think":
        stray_hair[:, 820:945] = False
    inpaint_mask = cv2.dilate(stray_hair.astype(np.uint8) * 255, np.ones((5, 5), np.uint8)) & body_bin
    if np.count_nonzero(inpaint_mask) > 0:
        bgr = cv2.inpaint(bgr, inpaint_mask, 5, cv2.INPAINT_TELEA)

    # 3) Also slightly expand collar/sweater behind the tiny left/right hair-tip notches (only inside shoulder contour!)
    # Left collar/shoulder pocket: ONLY strictly inside collar/shoulder line (x=778..828, y=476..506)
    # Right collar/shoulder pocket: ONLY strictly inside collar/shoulder line (x=922..972, y=476..506)
    shoulder_fill_zone = poly_mask([
        (774, 506), (826, 478), (826, 510), (774, 510)
    ]) | poly_mask([
        (924, 478), (976, 506), (976, 510), (924, 510)
    ])
    pocket_holes = (shoulder_fill_zone > 0) & (body_bin == 0)
    if np.count_nonzero(pocket_holes) > 0:
        # Inpaint pocket holes using nearby collar/sweater texture!
        bgr = cv2.inpaint(bgr, pocket_holes.astype(np.uint8) * 255, 7, cv2.INPAINT_TELEA)
        body_bin[pocket_holes] = 255

    # Smooth alpha edge & preserve outer char_alpha anti-aliasing
    body_alpha = cv2.GaussianBlur(body_bin, (3, 3), 0.75)
    # Keep original crisp char_alpha along outer arms/hands/sweater borders (outside neck/pocket extensions)
    outer_region = (neck_ext == 0) & (shoulder_fill_zone == 0)
    body_alpha = np.where(outer_region, np.minimum(body_alpha, char_alpha), body_alpha)

    return bgr, body_alpha


def extract_think_hand(think_img: np.ndarray, base_img: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """
    Extract ONLY Momo's curled thinking hand/fingers (x=822..926, y=462..640) from host_think_open.jpg
    strictly excluding the neck/collar background behind her fingers!
    """
    diff = lab_diff(think_img, base_img)
    x1, y1, x2, y2 = 818, 458, 945, 648
    roi = think_img[y1:y2, x1:x2]

    gc = np.full((H, W), cv2.GC_BGD, dtype=np.uint8)
    # Tight polygon tracing ONLY her curled fingers + palm + wrist (excludes right neck/collar!)
    allowed = poly_mask([
        (838, 464), (898, 464), (922, 518), (930, 565), (918, 638),
        (858, 638), (850, 588), (824, 558), (826, 502)
    ])
    sure_hand = poly_mask([
        (850, 476), (888, 476), (912, 535), (906, 612), (868, 612), (848, 545)
    ])
    # Explicitly exclude right neck/collar pocket above index knuckle & left collar below pinky
    excl_right_neck = poly_mask([(898, 458), (945, 458), (945, 520), (914, 508)])
    excl_left_collar = poly_mask([(818, 562), (852, 585), (852, 645), (818, 645)])

    gc[allowed > 0] = cv2.GC_PR_BGD
    gc[(allowed > 0) & (diff > 12.0)] = cv2.GC_PR_FGD
    gc[(allowed > 0) & (diff > 26.0)] = cv2.GC_FGD
    gc[sure_hand > 0] = cv2.GC_FGD
    gc[excl_right_neck > 0] = cv2.GC_BGD
    gc[excl_left_collar > 0] = cv2.GC_BGD

    roi_gc = gc[y1:y2, x1:x2].copy()
    bgd, fgd = np.zeros((1, 65), np.float64), np.zeros((1, 65), np.float64)
    cv2.grabCut(roi, roi_gc, None, bgd, fgd, 5, cv2.GC_INIT_WITH_MASK)

    bin_m = np.where((roi_gc == cv2.GC_FGD) | (roi_gc == cv2.GC_PR_FGD), 255, 0).astype(np.uint8)
    num, labels, stats, _ = cv2.connectedComponentsWithStats(bin_m)
    if num > 1:
        best = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
        bin_m = np.where(labels == best, 255, 0).astype(np.uint8)

    alpha_roi = cv2.GaussianBlur(bin_m, (3, 3), 0.7)
    # Feather out softly at the bottom wrist edge (y=600..638) so it blends seamlessly into body_think!
    for ly in range(alpha_roi.shape[0]):
        gy = y1 + ly
        if gy > 598:
            fade = max(0.0, min(1.0, (636 - gy) / 38.0))
            alpha_roi[ly, :] = (alpha_roi[ly, :].astype(np.float32) * fade).astype(np.uint8)

    full = np.zeros((H, W), dtype=np.uint8)
    full[y1:y2, x1:x2] = alpha_roi
    return think_img, full


def build_feathered_face_patch(
    src: np.ndarray,
    ref: np.ndarray,
    box: tuple[int, int, int, int],
    inner_poly: list[tuple[int, int]],
    feather_px: float,
    color_ring_px: int = 10,
) -> tuple[np.ndarray, dict]:
    """
    Create a tightly cropped RGBA face patch (mouth or eyes) with:
      - Perimeter skin color matching against `ref` (eliminates any brightness seam!)
      - Smooth feathered alpha mask centered on `inner_poly` (0 at box edges, 1 inside)
    """
    x1, y1, x2, y2 = box
    pw, ph = x2 - x1, y2 - y1

    # Localize polygon
    local_pts = [(px - x1, py - y1) for (px, py) in inner_poly]
    mask = np.zeros((ph, pw), dtype=np.uint8)
    cv2.fillPoly(mask, [np.array(local_pts, dtype=np.int32).reshape((-1, 1, 2))], 255)

    # Smooth feather via Gaussian blur
    k = int(feather_px * 3) | 1
    alpha_f = cv2.GaussianBlur(mask.astype(np.float32) / 255.0, (k, k), feather_px)
    # Guarantee 0.0 cleanly at outer 2px border so box edges NEVER show!
    border_fade = np.ones((ph, pw), dtype=np.float32)
    b = 6
    for i in range(b):
        w = i / float(b)
        border_fade[i, :] = np.minimum(border_fade[i, :], w)
        border_fade[ph - 1 - i, :] = np.minimum(border_fade[ph - 1 - i, :], w)
        border_fade[:, i] = np.minimum(border_fade[:, i], w)
        border_fade[:, pw - 1 - i] = np.minimum(border_fade[:, pw - 1 - i], w)
    alpha_f = np.clip(alpha_f * border_fade, 0.0, 1.0)

    # Color match on feather ring (where 0.05 < alpha < 0.65) so cheek/forehead skin matches ref 100%!
    src_crop = src[y1:y2, x1:x2]
    ref_crop = ref[y1:y2, x1:x2]
    ring = ((alpha_f > 0.05) & (alpha_f < 0.70)).astype(np.uint8) * 255
    matched = match_color_on_mask(src_crop, ref_crop, ring)

    rgba = np.dstack([matched, (alpha_f * 255.0).round().astype(np.uint8)])
    meta = {"x": x1, "y": y1, "w": pw, "h": ph}
    return rgba, meta


def save_cropped_rgba(bgr: np.ndarray, alpha: np.ndarray, out_path: Path, pad: int = 4) -> dict:
    ys, xs = np.where(alpha > 2)
    if len(xs) == 0:
        raise ValueError(f"Empty alpha mask for {out_path.name}")
    x1 = max(0, int(xs.min()) - pad)
    y1 = max(0, int(ys.min()) - pad)
    x2 = min(W, int(xs.max()) + 1 + pad)
    y2 = min(H, int(ys.max()) + 1 + pad)

    crop_bgr = bgr[y1:y2, x1:x2]
    crop_a = alpha[y1:y2, x1:x2]
    # Clean zero-alpha RGB premultiplication hygiene (prevent dark halos on CSS scaling)
    # Dilate foreground RGB into transparent 2px margin
    fg_bin = (crop_a > 128).astype(np.uint8)
    inv_fg = (1 - fg_bin) * 255
    # Only inpaint 3px margin outside alpha
    margin = cv2.dilate(fg_bin, np.ones((7, 7), np.uint8)) & (1 - fg_bin)
    if np.count_nonzero(margin) > 0:
        crop_bgr = cv2.inpaint(crop_bgr, (margin * 255).astype(np.uint8), 3, cv2.INPAINT_TELEA)

    rgba = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2RGBA)
    rgba[:, :, 3] = crop_a
    Image.fromarray(rgba).save(out_path, format="PNG", optimize=True)
    return {"file": out_path.name, "x": x1, "y": y1, "w": x2 - x1, "h": y2 - y1}


def save_rgba_direct(bgra: np.ndarray, out_path: Path) -> None:
    rgba = cv2.cvtColor(bgra, cv2.COLOR_BGRA2RGBA)
    Image.fromarray(rgba).save(out_path, format="PNG", optimize=True)


def make_checker(w: int, h: int, sq: int = 16) -> np.ndarray:
    yy, xx = np.mgrid[0:h, 0:w]
    c = (((xx // sq) + (yy // sq)) % 2).astype(np.uint8)
    out = np.zeros((h, w, 3), dtype=np.uint8)
    out[c == 0] = (52, 56, 62)
    out[c == 1] = (78, 82, 90)
    return out


def alpha_blit(canvas: np.ndarray, rgba_path: Path, x: int, y: int) -> None:
    im = np.array(Image.open(rgba_path).convert("RGBA"))
    h, w = im.shape[:2]
    # Clip to canvas
    x1, y1 = max(0, x), max(0, y)
    x2, y2 = min(canvas.shape[1], x + w), min(canvas.shape[0], y + h)
    if x2 <= x1 or y2 <= y1:
        return
    sx1, sy1 = x1 - x, y1 - y
    sx2, sy2 = sx1 + (x2 - x1), sy1 + (y2 - y1)
    src_bgr = im[sy1:sy2, sx1:sx2, [2, 1, 0]].astype(np.float32)
    a = im[sy1:sy2, sx1:sx2, 3:4].astype(np.float32) / 255.0
    dst = canvas[y1:y2, x1:x2].astype(np.float32)
    canvas[y1:y2, x1:x2] = np.clip(src_bgr * a + dst * (1.0 - a), 0, 255).astype(np.uint8)


def render_simulated_composite(
    rig: dict,
    pose: str,
    head_deg: float,
    head_dy: float,
    mouth: str,
    eyes: str,
    body_scale_y: float = 1.0,
) -> np.ndarray:
    canvas = cv2.imread(str(RIG_DIR / rig["bg"]["file"]))

    # 1) Body with breathing anchored at desk contact line
    bmeta = rig["bodies"][pose]
    body_im = np.array(Image.open(RIG_DIR / bmeta["file"]).convert("RGBA"))
    bh, bw = body_im.shape[:2]
    if abs(body_scale_y - 1.0) > 1e-4:
        new_h = int(round(bh * body_scale_y))
        body_scaled = cv2.resize(body_im, (bw, new_h), interpolation=cv2.INTER_LANCZOS4)
        by = bmeta["y"] + (bh - new_h)
        # Blit scaled body
        bgra_b = body_scaled
        x1, y1 = max(0, bmeta["x"]), max(0, by)
        x2, y2 = min(W, bmeta["x"] + bw), min(H, by + new_h)
        sx1, sy1 = x1 - bmeta["x"], y1 - by
        src_bgr = bgra_b[sy1:sy1+(y2-y1), sx1:sx1+(x2-x1), [2,1,0]].astype(np.float32)
        a = bgra_b[sy1:sy1+(y2-y1), sx1:sx1+(x2-x1), 3:4].astype(np.float32) / 255.0
        canvas[y1:y2, x1:x2] = np.clip(src_bgr * a + canvas[y1:y2, x1:x2].astype(np.float32) * (1 - a), 0, 255).astype(np.uint8)
    else:
        alpha_blit(canvas, RIG_DIR / bmeta["file"], bmeta["x"], bmeta["y"])

    # 2) Assemble Head + nested eyes + mouth onto full-size transparent buffer, then rotate around neck pivot!
    hmeta = rig["head"]
    head_buf = np.zeros((H, W, 4), dtype=np.uint8)
    him = np.array(Image.open(RIG_DIR / hmeta["file"]).convert("RGBA"))
    hx, hy, hw, hh = hmeta["x"], hmeta["y"], hmeta["w"], hmeta["h"]
    head_buf[hy:hy+hh, hx:hx+hw] = him

    def composite_rgba_onto_buf(buf: np.ndarray, patch_meta: dict):
        pim = np.array(Image.open(RIG_DIR / patch_meta["file"]).convert("RGBA"))
        px, py, pw, ph = patch_meta["x"], patch_meta["y"], patch_meta["w"], patch_meta["h"]
        pa = pim[:, :, 3:4].astype(np.float32) / 255.0
        dst_rgb = buf[py:py+ph, px:px+pw, :3].astype(np.float32)
        dst_a = buf[py:py+ph, px:px+pw, 3:4].astype(np.float32) / 255.0
        out_rgb = pim[:, :, :3].astype(np.float32) * pa + dst_rgb * (1.0 - pa)
        buf[py:py+ph, px:px+pw, :3] = np.clip(out_rgb, 0, 255).astype(np.uint8)
        buf[py:py+ph, px:px+pw, 3:4] = np.clip(np.maximum(dst_a, pa) * 255.0, 0, 255).astype(np.uint8)

    if eyes != "open":
        composite_rgba_onto_buf(head_buf, rig["eyes"][eyes])
    if mouth != "closed":
        composite_rgba_onto_buf(head_buf, rig["mouths"][mouth])

    # Rotate & nod head around neck pivot
    piv_x, piv_y = rig["neck_pivot"]["x"], rig["neck_pivot"]["y"]
    M = cv2.getRotationMatrix2D((piv_x, piv_y), -head_deg, 1.0)
    M[1, 2] += head_dy
    rot_head = cv2.warpAffine(head_buf, M, (W, H), flags=cv2.INTER_LANCZOS4, borderMode=cv2.BORDER_CONSTANT, borderValue=(0,0,0,0))
    ha = rot_head[:, :, 3:4].astype(np.float32) / 255.0
    hrgb = rot_head[:, :, [2, 1, 0]].astype(np.float32)
    canvas = np.clip(hrgb * ha + canvas.astype(np.float32) * (1.0 - ha), 0, 255).astype(np.uint8)

    # 3) Think hand overlay if pose == think
    if pose == "think":
        th = rig["think_hand"]
        alpha_blit(canvas, RIG_DIR / th["file"], th["x"], int(round(th["y"] + head_dy * 0.35)))

    # 4) Foreground laptop screen lid
    lap = rig["fg_laptop"]
    alpha_blit(canvas, RIG_DIR / lap["file"], lap["x"], lap["y"])
    return canvas


def main() -> None:
    RIG_DIR.mkdir(parents=True, exist_ok=True)
    SCRATCH.mkdir(parents=True, exist_ok=True)

    base = load_1080(MOMO_DIR / "host_base_closed.jpg")
    base_g = cv2.cvtColor(base, cv2.COLOR_BGR2GRAY).astype(np.float32)

    room_mask = np.zeros((H, W), dtype=np.uint8)
    room_mask[:, :500] = 255
    room_mask[:, 1250:] = 255
    room_mask[965:, :] = 255

    face_mask = np.zeros((H, W), dtype=np.uint8)
    face_mask[150:485, 700:1040] = 255
    face_mask[252:362, 748:968] = 0
    face_mask[376:472, 785:930] = 0

    bg = align_ecc(base_g, load_1080(ART_DIR / "empty_studio_room_1797471166516.jpg"), room_mask, "bg_studio")
    bg = match_color_on_mask(bg, base, room_mask)
    cv2.imwrite(str(RIG_DIR / "bg_studio.jpg"), bg, [cv2.IMWRITE_JPEG_QUALITY, 94])

    excited = align_ecc(base_g, load_1080(MOMO_DIR / "host_excited_closed.jpg"), room_mask, "excited")
    excited = match_color_on_mask(excited, base, room_mask)
    think = align_ecc(base_g, load_1080(MOMO_DIR / "host_think_open.jpg"), room_mask, "think")
    think = match_color_on_mask(think, base, room_mask)

    mouth_small = align_ecc(base_g, load_1080(ART_DIR / "host_mouth_small_1797478723705.jpg"), face_mask, "mouth_small")
    mouth_o = align_ecc(base_g, load_1080(ART_DIR / "host_mouth_o_soft_1797478762994.jpg"), face_mask, "mouth_o_soft")
    mouth_open = align_ecc(base_g, load_1080(MOMO_DIR / "host_base_open.jpg"), face_mask, "mouth_open")
    mouth_wide = align_ecc(base_g, load_1080(MOMO_DIR / "host_base_wide.jpg"), face_mask, "mouth_wide")
    eyes_half = align_ecc(base_g, load_1080(ART_DIR / "momo_mid_blink_1797471172371.jpg"), face_mask, "eyes_half")
    eyes_closed = align_ecc(base_g, load_1080(MOMO_DIR / "host_base_blink.jpg"), face_mask, "eyes_closed")

    # 1) Laptop lid foreground occlusion layer
    lap_alpha = extract_laptop_lid_mask(bg)
    lap_meta = save_cropped_rgba(bg, lap_alpha, RIG_DIR / "fg_laptop.png")
    print("[RIG] fg_laptop:", lap_meta)

    # 2) Character masks & Head mask
    char_base = extract_character_mask(base, bg, "base")
    char_exc = extract_character_mask(excited, bg, "excited")
    char_thk = extract_character_mask(think, bg, "think")

    head_alpha = extract_head_mask(base, char_base)
    head_meta = save_cropped_rgba(base, head_alpha, RIG_DIR / "head_base.png")
    print("[RIG] head_base:", head_meta)

    # 2b) Build mouth-free head layer (head_blank_mouth.png) for Live2D continuous parametric SVG mouth!
    # Cleanly remove static closed smile line (x=822..889, y=406..436) + subtle lower lip shadow dot
    # using smooth multi-pass inpainting + gentle bilateral skin smoothing inside the tiny mouth oval.
    blank_bgr = base.copy()
    mouth_erase = np.zeros((H, W), dtype=np.uint8)
    cv2.ellipse(mouth_erase, (855, 420), (38, 19), 0, 0, 360, 255, -1)
    inpainted = cv2.inpaint(blank_bgr, mouth_erase, 7, cv2.INPAINT_TELEA)
    # Softly smooth skin tone inside the erased oval so lighting gradient matches cheek 100%
    smooth_skin = cv2.GaussianBlur(inpainted, (15, 15), 5.0)
    soft_m = cv2.GaussianBlur(mouth_erase.astype(np.float32) / 255.0, (11, 11), 3.0)[:, :, None]
    # Blend: 55% Telea texture + 45% smooth gradient inside core, feathering cleanly to original skin at border
    reconstructed = inpainted.astype(np.float32) * 0.55 + smooth_skin.astype(np.float32) * 0.45
    blank_bgr = np.clip(
        reconstructed * soft_m + blank_bgr.astype(np.float32) * (1.0 - soft_m), 0, 255
    ).astype(np.uint8)
    # Save using the EXACT same crop box as head_base so coordinates match 1:1!
    hx, hy, hw, hh = head_meta["x"], head_meta["y"], head_meta["w"], head_meta["h"]
    head_orig_rgba = np.array(Image.open(RIG_DIR / "head_base.png").convert("RGBA"))
    blank_rgba = head_orig_rgba.copy()
    blank_crop_rgb = cv2.cvtColor(blank_bgr[hy:hy+hh, hx:hx+hw], cv2.COLOR_BGR2RGB)
    blank_rgba[:, :, :3] = np.where(
        head_orig_rgba[:, :, 3:4] > 0, blank_crop_rgb, head_orig_rgba[:, :, :3]
    )
    Image.fromarray(blank_rgba).save(RIG_DIR / "head_blank_mouth.png", format="PNG", optimize=True)
    print("[RIG] head_blank_mouth saved (same bounds as head_base)")

    # 3) Clean body layers with neck extension & zero ghost hair
    bodies_meta = {}
    for pname, pimg, pchar in [
        ("base", base, char_base),
        ("excited", excited, char_exc),
        ("think", think, char_thk),
    ]:
        b_bgr, b_alpha = build_clean_body_layer(pimg, base, pchar, head_alpha, pname)
        bodies_meta[pname] = save_cropped_rgba(b_bgr, b_alpha, RIG_DIR / f"body_{pname}.png")
        print(f"[RIG] body_{pname}:", bodies_meta[pname])

    # 4) Think hand foreground overlay
    th_bgr, th_alpha = extract_think_hand(think, base)
    th_meta = save_cropped_rgba(th_bgr, th_alpha, RIG_DIR / "think_hand.png")
    print("[RIG] think_hand:", th_meta)

    # 5) Localized soft-feathered Mouth patches (inside chin boundary so chin line stays 100% locked!)
    # Mouth center is around (858, 418); chin dark contour is at y=468.
    mouth_box = (794, 380, 922, 462)
    mouth_inner = [
        (824, 398), (892, 398), (902, 418), (888, 442), (858, 448), (828, 442), (814, 418)
    ]
    mouths_meta = {}
    for mname, mimg in [
        ("small", mouth_small),
        ("o", mouth_o),
        ("open", mouth_open),
        ("wide", mouth_wide),
    ]:
        rgba, meta = build_feathered_face_patch(mimg, base, mouth_box, mouth_inner, feather_px=6.5)
        fname = f"mouth_{mname}.png"
        save_rgba_direct(rgba, RIG_DIR / fname)
        meta["file"] = fname
        mouths_meta[mname] = meta
        print(f"[RIG] {fname}:", meta)

    # 6) Localized soft-feathered Eye + Eyebrow patches (covering both eyes & brows cleanly!)
    # Left eye+brow: x=764..848, y=262..342; Right eye+brow: x=884..956, y=262..342
    # Wait: glasses rims sit around (762..852, 276..356) and (878..958, 276..356) —
    # because ECC registration is 0.02px accurate, including the two eyes+brows smoothly inside
    # a single clean feathered oval mask preserves the glasses rims with ZERO ghosting!
    eyes_box = (750, 248, 968, 362)
    eyes_inner = [
        (766, 268), (846, 264), (866, 278), (888, 264), (952, 268),
        (954, 336), (920, 344), (884, 336), (866, 316), (848, 336),
        (806, 344), (766, 336)
    ]
    eyes_meta = {}
    for ename, eimg in [("half", eyes_half), ("closed", eyes_closed)]:
        rgba, meta = build_feathered_face_patch(eimg, base, eyes_box, eyes_inner, feather_px=5.5)
        fname = f"eyes_{ename}.png"
        save_rgba_direct(rgba, RIG_DIR / fname)
        meta["file"] = fname
        eyes_meta[ename] = meta
        print(f"[RIG] {fname}:", meta)

    rig = {
        "canvas": {"w": W, "h": H},
        "neck_pivot": {"x": 872, "y": 488},
        "body_anchor": {"x": 858, "y": 948},
        "bg": {"file": "bg_studio.jpg", "x": 0, "y": 0, "w": W, "h": H},
        "fg_laptop": lap_meta,
        "head": head_meta,
        "bodies": bodies_meta,
        "think_hand": th_meta,
        "mouths": mouths_meta,
        "eyes": eyes_meta,
    }
    (RIG_DIR / "rig.json").write_text(json.dumps(rig, indent=2), encoding="utf-8")
    print("[RIG] Wrote", RIG_DIR / "rig.json")

    # --- Visual QA Sheets ---
    # Sheet 1: Extracted layers on checkerboard
    tiles = []
    for title, fname in [
        ("head_base", "head_base.png"),
        ("body_base", "body_base.png"),
        ("body_excited", "body_excited.png"),
        ("body_think", "body_think.png"),
        ("think_hand", "think_hand.png"),
        ("fg_laptop", "fg_laptop.png"),
    ]:
        im = np.array(Image.open(RIG_DIR / fname).convert("RGBA"))
        th_h, th_w = 340, 340
        scale = min((th_w - 20) / im.shape[1], (th_h - 36) / im.shape[0])
        nw, nh = max(1, int(im.shape[1] * scale)), max(1, int(im.shape[0] * scale))
        rs = cv2.resize(im, (nw, nh), interpolation=cv2.INTER_AREA)
        bg_ck = make_checker(th_w, th_h)
        ox, oy = (th_w - nw) // 2, 28 + (th_h - 32 - nh) // 2
        a = rs[:, :, 3:4].astype(np.float32) / 255.0
        rgb = rs[:, :, [2, 1, 0]].astype(np.float32)
        bg_ck[oy:oy+nh, ox:ox+nw] = np.clip(rgb * a + bg_ck[oy:oy+nh, ox:ox+nw].astype(np.float32) * (1 - a), 0, 255).astype(np.uint8)
        cv2.putText(bg_ck, title, (10, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.65, (255, 240, 180), 2)
        tiles.append(bg_ck)
    sheet1 = np.vstack([np.hstack(tiles[:3]), np.hstack(tiles[3:])])
    cv2.imwrite(str(SCRATCH / "qa_layers_checkerboard.jpg"), sheet1, [cv2.IMWRITE_JPEG_QUALITY, 92])

    # Sheet 2: 6 simulated live animation composites (cropped on Momo x=440..1240, y=80..980 so every seam is visible!)
    scenarios = [
        ("1. Rest (base 0deg)", "base", 0.0, 0.0, "closed", "open", 1.000),
        ("2. Talk O (+3.8deg nod)", "base", 3.8, 4.0, "o", "open", 1.012),
        ("3. Emphasis Wide (-3.8deg)", "base", -3.8, 5.0, "wide", "open", 1.006),
        ("4. Mid-Blink + Open (+2deg)", "base", 2.0, 1.5, "open", "half", 1.008),
        ("5. Excited + Blink (+3.2deg)", "excited", 3.2, -2.0, "wide", "closed", 1.014),
        ("6. Think + O (-2.2deg)", "think", -2.2, 2.5, "o", "half", 1.005),
    ]
    comp_tiles = []
    for label, p, deg, dy, m, e, bsy in scenarios:
        comp = render_simulated_composite(rig, p, deg, dy, m, e, bsy)
        crop = comp[80:980, 440:1240]
        thumb = cv2.resize(crop, (420, 472), interpolation=cv2.INTER_AREA)
        cv2.rectangle(thumb, (0, 0), (420, 32), (24, 24, 28), -1)
        cv2.putText(thumb, label, (10, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 238, 175), 2)
        comp_tiles.append(thumb)
    sheet2 = np.vstack([np.hstack(comp_tiles[:3]), np.hstack(comp_tiles[3:])])
    cv2.imwrite(str(SCRATCH / "qa_composites.jpg"), sheet2, [cv2.IMWRITE_JPEG_QUALITY, 93])

    # Sheet 3: Super close-up of face & neck seams under +4deg / -4deg rotation (680..1060, 220..560)
    closeups = []
    for label, p, deg, dy, m, e in [
        ("O +4deg", "base", 4.0, 4.0, "o", "open"),
        ("Wide -4deg", "base", -4.0, 5.0, "wide", "open"),
        ("HalfBlink +2deg", "base", 2.0, 1.0, "open", "half"),
        ("Think -2.2deg", "think", -2.2, 2.5, "o", "open"),
    ]:
        comp = render_simulated_composite(rig, p, deg, dy, m, e, 1.01)
        cu = comp[210:560, 680:1060].copy()
        cv2.rectangle(cu, (0, 0), (380, 28), (24, 24, 28), -1)
        cv2.putText(cu, label, (8, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (255, 238, 175), 2)
        closeups.append(cu)
    cv2.imwrite(str(SCRATCH / "qa_closeups.jpg"), np.hstack(closeups), [cv2.IMWRITE_JPEG_QUALITY, 94])
    print("[QA] Saved qa_layers_checkerboard.jpg, qa_composites.jpg, qa_closeups.jpg")


if __name__ == "__main__":
    main()
