"""One style per hull: which patches of that hull's own texture its modules are cut from.

A module carries no texture. Its faces point into the hull's 2048 px sheet and wear the hull's own
materials in the game, so it always matches the ship, whatever paint the pilot picked.

A patch is a rectangle (left, top, right, bottom) in pixels. Several patches under one name are used in
turn, so neighbouring plates do not look stamped. The strips at the foot of every sheet repeat sideways;
only their height counts. `density` is how many of the sheet's pixels one game unit of module shows.
"""

STYLES = {
    "aurora-f7": {
        "hull": "human_light", "prefix": "AURORA_F7", "scale": 0.49, "density": 860, "language": "human", "heavy": 0,
        "white": [(868, 326, 1200, 394), (452, 505, 800, 562), (505, 988, 690, 1052), (1220, 328, 1400, 392)],
        "grey": [(1452, 62, 1770, 108), (748, 418, 905, 494), (112, 1070, 420, 1150)],
        "accent": [(506, 1080, 542, 1116)],
        "black": [(60, 612, 296, 690)],
        "panel": (1436, 1588), "greeble": (1594, 1748), "ribs": (1756, 1802), "heat": (1808, 1896),
        "lights": (1902, 1922), "hazard": (1931, 1948), "carbon": (1962, 2040),
    },
    "aurora-h7": {
        "hull": "human_medium", "prefix": "AURORA_H7", "scale": 0.195, "density": 640, "language": "human", "heavy": 1,
        "white": [(690, 224, 1036, 288), (862, 552, 1208, 610), (134, 1396, 384, 1506), (132, 1258, 334, 1360), (430, 1384, 596, 1500)],
        "grey": [(1026, 1396, 1276, 1506)],
        "accent": [(444, 1514, 490, 1536)],
        "black": [(572, 428, 800, 494)],
        "panel": (1582, 1672), "greeble": (1680, 1770), "ribs": (1778, 1820), "heat": (1828, 1880),
        "lights": (1888, 1908), "hazard": (1937, 1955), "carbon": (1966, 2040),
    },
    "starpiercer": {
        "hull": "starpiercer", "prefix": "STARPIERCER", "scale": 0.169, "density": 640, "language": "piercer", "heavy": 0, "tip": True,
        "white": [(1532, 90, 1700, 146), (1120, 576, 1340, 620), (1104, 524, 1296, 568), (556, 46, 800, 78)],
        "grey": [(1124, 414, 1470, 488), (300, 938, 640, 974)],
        "accent": [(1584, 395, 1646, 409), (1128, 1065, 1163, 1087)],
        "black": [(1430, 580, 1590, 690), (768, 650, 866, 716)],
        "panel": (1550, 1672), "greeble": (1680, 1812), "ribs": (1820, 1860), "heat": (1866, 1936),
        "lights": (1942, 1960), "hazard": (1970, 1985), "carbon": (2012, 2044),
    },
    "talon": {
        "hull": "talon_light", "prefix": "ALIEN_INTERCEPTOR", "scale": 0.663, "density": 600, "language": "alien", "heavy": 0,
        "white": [(396, 306, 452, 430), (600, 1206, 720, 1318), (330, 884, 470, 962), (404, 452, 560, 484), (880, 1206, 1000, 1300)],
        "grey": [(1000, 866, 1240, 946), (230, 50, 560, 88)],
        "accent": [(1010, 1030, 1090, 1070)],
        "black": [(708, 528, 990, 588), (560, 640, 740, 700)],
        "panel": (1550, 1688), "greeble": (1696, 1836), "ribs": (1844, 1886), "heat": (1892, 1970),
        "lights": (1978, 1998), "hazard": (2004, 2020), "carbon": (2026, 2046),
    },
}
