"""The password hash itself, at its real strength (the other tests use a quick one)."""
import unittest
from unittest import mock

from app.core import passwords as p


class Hashes(unittest.TestCase):
    def test_salted_scrypt(self):
        with mock.patch.multiple(p, LOG2_N=15, P=3):
            one, two = p.hashed("violet-canyon-82"), p.hashed("violet-canyon-82")
        self.assertNotEqual(one, two)
        self.assertTrue(one.startswith("scrypt$15$8$3$"))
        self.assertTrue(p.matches("violet-canyon-82", one))  # it reads the strength from the hash
        self.assertFalse(p.matches("Violet-canyon-82", one))
        self.assertFalse(p.matches("violet-canyon-82", None))

    def test_long_ones_arent_cut_short(self):
        h = p.hashed("a1" + "b" * 126)
        self.assertFalse(p.matches("a1" + "b" * 126 + "c", h))


if __name__ == "__main__":
    unittest.main()
