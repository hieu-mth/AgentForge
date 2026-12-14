"""Character registry tests: persistence, version safety and validation."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from agentforge.paths import REPOSITORY_ROOT
from agentforge.features.film_studio import characters as registry
from agentforge.features.film_studio.characters import list_characters, save_character

class CharacterRegistryTests(unittest.TestCase):
    def test_create_update_and_stale_version(self):
        with tempfile.TemporaryDirectory() as tmp:
            db=Path(tmp)/"characters.db"
            self.assertEqual(list_characters(db)["characters"], [])
            first=save_character({"name":"Mèo Mun","species":"mèo","personality":"ham ăn"},db)
            self.assertEqual(first["version"],1)
            self.assertEqual(len(list_characters(db)["characters"]),1)
            second=save_character({"id":first["id"],"expected_version":1,
                "name":"Mèo Mun","species":"mèo","personality":"thích ngủ"},db)
            self.assertEqual(second["version"],2)
            with self.assertRaises(ValueError):
                save_character({"id":first["id"],"expected_version":1,"name":"Sai"},db)
            self.assertEqual(list_characters(db)["characters"][0]["personality"],"thích ngủ")
    def test_read_only_get_does_not_create_database_or_parent(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "nested" / "missing.sqlite3"
            self.assertEqual(list_characters(db), {"characters": []})
            self.assertFalse(db.exists())
            self.assertFalse(db.parent.exists())

    def test_default_db_ignores_process_working_directory(self):
        with patch.dict("os.environ", {"AGENTFORGE_CHARACTER_DB": "data/characters.sqlite3"}):
            self.assertEqual(registry._db_path(),
                             REPOSITORY_ROOT / "data" / "characters.sqlite3")

    def test_rejects_symlink_storage(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            real = root / "storage"
            real.mkdir()
            alias = root / "alias"
            try:
                alias.symlink_to(real, target_is_directory=True)
            except (OSError, NotImplementedError):
                self.skipTest("Symlinks unavailable")
            with self.assertRaises(PermissionError):
                list_characters(alias / "characters.sqlite3")
            with self.assertRaises(PermissionError):
                save_character({"name": "No linked storage"}, alias / "characters.sqlite3")
            self.assertFalse((real / "characters.sqlite3").exists())

    def test_typed_subjects_relationships_and_legacy_updates(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "characters.db"
            prop = save_character({"name": "Blue phone", "kind": "prop", "relationships": []}, db)
            animal = save_character({"name": "Tabby"}, db)
            self.assertNotIn("kind", animal)
            relation = {"target_id": prop["id"], "label": " hides this phone "}
            updated = save_character({"id": animal["id"], "expected_version": 1, "name": "Tabby",
                                      "kind": "animal", "relationships": [relation]}, db)
            self.assertEqual(updated["relationships"], [{**relation, "label": "hides this phone"}])
            legacy_edit = save_character({"id": animal["id"], "expected_version": 2, "name": "Tabby"}, db)
            self.assertEqual(legacy_edit["kind"], "animal")
            self.assertEqual(legacy_edit["relationships"], updated["relationships"])
            listed = {row["id"]: row for row in list_characters(db)["characters"]}
            self.assertEqual(listed[prop["id"]]["kind"], "prop")
            self.assertEqual(listed[animal["id"]]["relationships"], updated["relationships"])

    def test_invalid_relationship_rolls_back_metadata_and_revision(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / "characters.db"
            actor = save_character({"name": "Actor"}, db)
            edit = {"id": actor["id"], "expected_version": 1, "name": "Changed", "kind": "human"}
            for bad in ([{"target_id": actor["id"], "label": "self"}],
                        [{"target_id": "f"*32, "label": "missing"}],
                        [{"target_id": "f"*32, "label": "same"}]*2):
                with self.assertRaises(ValueError):
                    save_character({**edit, "relationships": bad}, db)
            row = list_characters(db)["characters"][0]
            self.assertEqual((row["name"], row["version"]), ("Actor", 1))
            self.assertNotIn("kind", row)

    def test_invalid_inputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            db=Path(tmp)/"characters.db"
            for bad in ({},{"name":""},{"name":"x"*101},{"name":123},
                        {"name":"OK","appearance":123}):
                with self.assertRaises(ValueError):
                    save_character(bad,db)

if __name__=="__main__":
    unittest.main()
