"""Generates the app icon used by electron-builder (build/icon.ico)."""
from PIL import Image, ImageDraw

SIZE = 256
img = Image.new("RGBA", (SIZE, SIZE), (0, 0, 0, 0))
draw = ImageDraw.Draw(img)

# Rounded square with a diagonal emerald -> gold gradient.
radius = 56
gradient = Image.new("RGBA", (SIZE, SIZE))
gdraw = ImageDraw.Draw(gradient)
for y in range(SIZE):
    for x in range(0, SIZE, 4):
        t = (x + y) / (2.0 * SIZE)
        r = int(108 + (226 - 108) * t)
        g = int(192 + (180 - 192) * t)
        b = int(125 + (85 - 125) * t)
        gdraw.rectangle([x, y, x + 4, y + 1], fill=(r, g, b, 255))

mask = Image.new("L", (SIZE, SIZE), 0)
mdraw = ImageDraw.Draw(mask)
mdraw.rounded_rectangle([8, 8, SIZE - 8, SIZE - 8], radius=radius, fill=255)
img.paste(gradient, (0, 0), mask)

# Inner pixel grid, echoing a 16x16 texture.
draw = ImageDraw.Draw(img)
grid_origin = 56
cell = (SIZE - 2 * grid_origin) // 4
accent = (18, 26, 22, 90)
for i in range(1, 4):
    draw.line([grid_origin + i * cell, grid_origin, grid_origin + i * cell, SIZE - grid_origin], fill=accent, width=6)
    draw.line([grid_origin, grid_origin + i * cell, SIZE - grid_origin, grid_origin + i * cell], fill=accent, width=6)

# One highlighted pixel block (a "painted" cell).
draw.rounded_rectangle(
    [grid_origin + cell + 6, grid_origin + cell + 6, grid_origin + 2 * cell - 6, grid_origin + 2 * cell - 6],
    radius=10,
    fill=(24, 34, 27, 180),
)

# Subtle inner highlight.
draw.rounded_rectangle([8, 8, SIZE - 8, SIZE - 8], radius=radius, outline=(255, 255, 255, 60), width=4)

img.save("build/icon.png")
img.save(
    "build/icon.ico",
    sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)],
)
print("icon written")
