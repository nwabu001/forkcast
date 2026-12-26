import sys
from fontTools.ttLib import TTFont
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen

OUT = sys.argv[1]
FONT = "/usr/share/fonts/opentype/inter/InterDisplay-SemiBold.otf"

INK="#0B1220"; PAPER="#FAFAF7"; MUTED_L="#A3ADBD"; MUTED_D="#4A5568"
G1="#3EE3A0"; G2="#0E9F6E"

def text_path(text, size, x0, baseline, tracking=-0.02):
    f = TTFont(FONT); gs = f.getGlyphSet(); cmap = f.getBestCmap()
    upm = f['head'].unitsPerEm; s = size/upm
    pen = SVGPathPen(gs); x = 0.0
    for ch in text:
        g = cmap[ord(ch)]
        tp = TransformPen(pen, (s,0,0,-s,x0+x,baseline))
        gs[g].draw(tp)
        x += gs[g].width*s + tracking*size
    return pen.getCommands(), x - tracking*size

def mark(stem, muted, ring_fill, uid, tx=0, ty=0, sc=1.0):
    # 64x64 grid. Origin checkpoint at bottom, three futures, centre one wins.
    return f'''<g transform="translate({tx} {ty}) scale({sc})">
  <defs><linearGradient id="win{uid}" x1="32" y1="40" x2="32" y2="6" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="{G2}"/><stop offset="1" stop-color="{G1}"/></linearGradient></defs>
  <g fill="none" stroke-linecap="round" stroke-width="4.6">
    <path d="M32 38 C32 28 17 29 17 17.5" stroke="{muted}"/>
    <path d="M32 38 C32 28 47 29 47 17.5" stroke="{muted}"/>
    <path d="M32 52 L32 38" stroke="{stem}"/>
    <path d="M32 38 L32 14" stroke="url(#win{uid})"/>
  </g>
  <circle cx="17" cy="14.5" r="3.6" fill="{ring_fill}" stroke="{muted}" stroke-width="2.6"/>
  <circle cx="47" cy="14.5" r="3.6" fill="{ring_fill}" stroke="{muted}" stroke-width="2.6"/>
  <circle cx="32" cy="9.5" r="6.2" fill="url(#win{uid})"/>
  <circle cx="32" cy="9.5" r="2.2" fill="{ring_fill}"/>
  <circle cx="32" cy="55.5" r="4.2" fill="{stem}"/>
</g>'''

def svg(w,h,body,bg=None):
    b = f'<rect width="{w}" height="{h}" fill="{bg}"/>' if bg else ''
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">{b}{body}</svg>\n'

def save(name, s): open(f"{OUT}/{name}","w").write(s)

# Marks
save("forkcast-mark.svg", svg(64,64, mark(INK, MUTED_L, PAPER, "a")))
save("forkcast-mark-dark.svg", svg(64,64, mark("#FFFFFF", MUTED_D, INK, "b")))

# Lockups (mark + wordmark)
def lockup(dark, uid):
    stem = "#FFFFFF" if dark else INK; muted = MUTED_D if dark else MUTED_L
    fill = INK if dark else PAPER; txt = "#FFFFFF" if dark else INK
    d, tw = text_path("forkcast", 64, 92, 66)
    w = int(92+tw+8)
    body = mark(stem, muted, fill, uid, 0, 4, 1.25) + f'<path d="{d}" fill="{txt}"/>'
    return svg(w, 88, body, INK if dark else None), w
s,_ = lockup(False,"c"); save("forkcast-lockup.svg", s)
s,_ = lockup(True,"d"); save("forkcast-lockup-dark.svg", s)

# App icon 512
icon = f'''<defs><radialGradient id="bgr" cx="50%" cy="18%" r="85%">
<stop offset="0" stop-color="#18243A"/><stop offset="1" stop-color="{INK}"/></radialGradient></defs>
<rect width="512" height="512" rx="116" fill="url(#bgr)"/>
<rect x="1.5" y="1.5" width="509" height="509" rx="114.5" fill="none" stroke="#FFFFFF" stroke-opacity=".08" stroke-width="3"/>
''' + mark("#FFFFFF", "#56637A", INK, "e", 64, 56, 6.0)
save("app-icon.svg", svg(512,512,icon))
fav = f'<rect width="64" height="64" rx="14" fill="{INK}"/>' + mark("#FFFFFF", "#56637A", INK, "f", 6, 5, 0.82)
save("favicon.svg", svg(64,64,fav))

# Social card 1200x630
d1,_ = text_path("forkcast", 96, 300, 300)
d2,_ = text_path("Every bug, fixed in parallel futures.", 44, 96, 430, -0.01)
d3,_ = text_path("Merge the one that passes.", 44, 96, 488, -0.01)
og = f'''<defs><radialGradient id="ogbg" cx="80%" cy="10%" r="90%"><stop offset="0" stop-color="#14304A"/><stop offset="1" stop-color="{INK}"/></radialGradient></defs>
<rect width="1200" height="630" fill="url(#ogbg)"/>''' + mark("#FFFFFF","#56637A",INK,"g",96,180,2.9) + \
f'<path d="{d1}" fill="#FFFFFF"/><path d="{d2}" fill="#C9D3E3"/><path d="{d3}" fill="{G1}"/>'
save("og-image.svg", svg(1200,630,og))
print("ok")
