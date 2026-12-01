"""Small summer twig illustrations used for the inferred crown interior and distant views."""

import math
import random
from PIL import Image, ImageDraw
from common import DATA


def build():
    size = 256
    img = Image.new("RGBA", (4 * size, 2 * size))
    for k in range(8):
        rng = random.Random(741 + k)
        card = Image.new("RGBA", (size, size))
        draw = ImageDraw.Draw(card)

        def blade(x, y, tx, ty, width, kind):
            dx, dy = tx - x, ty - y
            n = math.hypot(dx, dy)
            px, py = -dy / n, dx / n
            sides = [[], []]
            for j in range(21):
                u = j / 20
                s = math.sin(math.pi * u) ** (0.6 if kind in (4, 6) else 0.85)
                if kind == 1:
                    s *= 0.68 + 0.32 * math.cos(u * 6 * math.pi) ** 2
                if kind in (0, 1, 2):
                    s *= 0.90 + 0.10 * (j % 2)
                if kind == 6:
                    s *= u * 1.9
                for a, sign in enumerate((-1, 1)):
                    sides[a].append(
                        (
                            x + dx * u + px * s * width * sign,
                            y + dy * u + py * s * width * sign,
                        )
                    )
            tone = rng.randint(181, 242)
            draw.polygon(
                sides[0] + sides[1][::-1],
                fill=(tone, int(tone * 0.99), int(tone * 0.87), 255),
            )
            draw.line((x, y, tx, ty), fill=(160, 161, 116, 230), width=1)

        for side in (-1, 1):
            for i in range(5):
                x = 124 + i * 2
                y = 235 - i * 37
                tx = x + side * (97 - i * 11)
                ty = y - 39
                draw.line((x, y, tx, ty), fill=(115, 124, 80, 255), width=2)
                if k in (3, 7):
                    for j in range(1, 7 if k == 3 else 13):
                        f = j / (7 if k == 3 else 14)
                        cx = x + (tx - x) * f
                        cy = y + (ty - y) * f
                        for sigma in (-1, 1):
                            blade(
                                cx,
                                cy,
                                cx + side * (13 if k == 3 else 9),
                                cy + sigma * (19 if k == 3 else 16),
                                5 if k == 3 else 1.8,
                                k,
                            )
                elif k == 2:
                    for theta in (-1, -0.54, 0, 0.54, 1):
                        ang = theta + (-0.8 if side < 0 else 0.8)
                        blade(
                            tx,
                            ty,
                            tx + math.sin(ang) * 29,
                            ty - math.cos(ang) * 34,
                            7,
                            k,
                        )
                else:
                    for j in [0.48, 0.93]:
                        cx = x + (tx - x) * j
                        cy = y + (ty - y) * j
                        blade(
                            cx,
                            cy,
                            cx + side * (19 + rng.random() * 7),
                            cy - 27 - rng.random() * 12,
                            (12 if k in (4, 6, 1) else 6 if k == 5 else 9),
                            k,
                        )
        draw.line((123, 250, 134, 48), fill=(99, 110, 66, 235), width=2)
        img.paste(card, ((k % 4) * size, (k // 4) * size))
    img.save(DATA / "arbres" / "feuillages.webp", quality=90, method=6)


if __name__ == "__main__":
    build()
