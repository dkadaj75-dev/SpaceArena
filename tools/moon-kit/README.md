# Moon kit

Makes the pictures of the Moon and the Earth for the film that opens the Solo mission, into `content/textures/moon/`.
The game's side of it is `client/src/game/solo/MoonView.ts`.

    pip install numpy scipy numba pillow requests h5py
    python fetch.py moon-work        # 9 GB read, 1.4 GB kept; about ten minutes
    python bake.py moon-work         # a minute for each side
    python earth.py

- `fetch.py` streams the surveys of the real Moon (heights, brightness, colour) and shrinks them on the way.
- `bake.py` lights them: for every pixel it follows the sunlight across the real ground, so the shadows are the ones
  those mountains cast. `VIEWS` lists the pictures and `CITIES` the lights people have added. `python bake.py moon-work
  near-side lights` redraws only those.
- `earth.py` fetches one weather satellite picture of the Earth, half in daylight.

For each side there is a `day` picture (and a `-small` one for phones), stored as the cube root of the light so that
the night side keeps its detail; `lights`, stored as the square root; `relief`, the height of the ground, which gives
the Moon its rough edge; and `tint`, its faint colours. They are flat maps in Lambert's equal-area projection.

The sun is part of the pictures. If it moves in `bake.py`, move `SUN` in `MoonView.ts` too; a test compares them.
