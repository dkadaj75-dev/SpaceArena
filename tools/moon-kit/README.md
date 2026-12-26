# Moon kit

Makes the pictures of the Moon, the Earth, Mars, Europa and Jupiter for the films that open the Solo missions, into
`content/textures/moon/`, `mars/` and `europa/`, and the skies over the maps of Mars and Europa. The game's side of it is `client/src/game/solo/OrbitView.ts`.

    pip install numpy scipy numba pillow requests h5py
    python fetch.py moon-work        # 9 GB read, 1.4 GB kept; about ten minutes
    python bake.py moon-work         # a minute for each side
    python earth.py

    python fetch.py mars-work mars   # 12 GB read, 2.1 GB kept
    python mars.py mars-work         # two minutes for each view
    python canyon.py mars-work       # a minute

    pip install tifffile imagecodecs
    python fetch.py europa-work europa    # 230 MB
    python europa.py europa-work
    python jupiter.py europa-work    # fetches Hubble's three frames itself
    python europa_sky.py

- `fetch.py` streams the surveys of the real Moon (heights, brightness, colour) and shrinks them on the way.
- `bake.py` lights them: for every pixel it follows the sunlight across the real ground, so the shadows are the ones
  those mountains cast. `VIEWS` lists the pictures and `CITIES` the lights people have added. `python bake.py moon-work
  near-side lights` redraws only those.
- `earth.py` fetches one weather satellite picture of the Earth, half in daylight.
- `mars.py` does the same as `bake.py` for Mars, with its `VIEWS`, `SUN` and lights of its own: the globe, and Valles
  Marineris from low above it.
- `canyon.py` stands on the floor of the real canyon and draws what is all round, through Mars's dust:
  `content/skyboxes/valles-marineris.webp`. Its `SUN` is the one the map was lit by, in `tools/arena-kit/valles.py`.
- `europa.py` lays the best pictures of the ice round Conamara over the map of the whole moon. They carry their own
  sunlight, so nothing is lit from heights here: nobody has measured those from pole to pole.
- `jupiter.py` puts Hubble's red, green and violet frames of Jupiter together into one round picture, which the map hangs in its sky.
- `europa_sky.py` draws the black sky behind that, with the Milky Way and the glare of the sun. Its `SUN` is that of
  `tools/arena-kit/conamara.py`.

For each side there is a `day` picture (and a `-small` one for phones), stored as the cube root of the light so that
the night side keeps its detail; `lights`, stored as the square root; `relief`, the height of the ground, which gives
the Moon its rough edge; and `tint`, its faint colours. They are flat maps in Lambert's equal-area projection.

The sun is part of the pictures. If it moves in `bake.py`, `mars.py` or `europa.py`, move it in `BODIES` in `OrbitView.ts` too; a test compares them.
