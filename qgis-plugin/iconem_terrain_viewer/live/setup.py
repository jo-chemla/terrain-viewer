"""Build glue of pyproject.toml: the version is the plugin's
(../metadata.txt), and the one asset the modules read (the colour ramps,
../assets/colorramp_stops.json) is copied into the built package as
_assets/, where ramps.py looks first. Both are outside this folder, which a
declarative pyproject.toml cannot reach."""
import configparser
import os
import shutil

from setuptools import setup
from setuptools.command.build_py import build_py

HERE = os.path.dirname(os.path.abspath(__file__))
PLUGIN = os.path.dirname(HERE)


def plugin_version():
    meta = configparser.ConfigParser(interpolation=None)
    if not meta.read(os.path.join(PLUGIN, "metadata.txt"), encoding="utf-8"):
        return "0.0.0"  # built away from the plugin's folder
    return meta["general"]["version"]


class BuildPy(build_py):
    def run(self):
        super().run()
        src = os.path.join(PLUGIN, "assets", "colorramp_stops.json")
        if os.path.isfile(src):
            dst = os.path.join(self.build_lib, "terrain_viewer_live", "_assets")
            os.makedirs(dst, exist_ok=True)
            shutil.copy2(src, dst)


setup(version=plugin_version(), cmdclass={"build_py": BuildPy})
