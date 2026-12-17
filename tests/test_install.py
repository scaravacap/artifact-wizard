import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import install


class InstallTests(unittest.TestCase):
    def setUp(self):
        self.args = ["install.py", "--profile", "sandbox", "--warehouse-id", "0123456789abcdef",
                     "--workspace", "https://workspace.example", "--catalog", "sandbox", "--name", "mi-wizard"]
        self.owner = "user@example.org"
        self.sql = []
        self.commands = []

    def cli(self, cmd, **kwargs):
        self.commands.append(cmd)
        def reply(value):
            return subprocess.CompletedProcess(cmd, 0, stdout=value if isinstance(value, str) else json.dumps(value))

        if cmd[:2] == ("databricks", "--version"):
            return reply("Databricks CLI v1.25.0")
        if cmd[0] == "node" and cmd[1] == "-p":
            return reply("24")
        if "-o" not in cmd:
            return reply("")
        key = " ".join(cmd[1:3])
        if key == "api post":
            statement = json.loads(cmd[cmd.index("--json")+1])["statement"]
            self.sql.append(statement)
            return reply({"status":{"state":"SUCCEEDED"}, "result":{"data_array":[[self.owner]]}})
        result = {
            "auth describe": {"details":{"host":"https://workspace.example"}},
            "current-user me": {"userName": self.owner},
            "apps list": [], "schemas list": [], "postgres list-projects": [],
            "bundle validate": {"resources":{"apps":{"app":{"name":"mi-wizard"}}}},
            "postgres list-branches": [{"name":"projects/mi-wizard/branches/production","status":{"default":True}}],
            "postgres list-databases": [{"name":"db","status":{"postgres_database":"databricks_postgres"}}],
            "apps get": {"service_principal_client_id":"00000000-0000-0000-0000-000000000001",
                         "url":"https://portal.example"},
            "groups list": [{"displayName":"group"}],
        }
        return reply(result.get(key, {}))

    def run_install(self, *extra):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for name in ("app", "agent", "artifacts", "scripts", "sql"):
                (root / name).symlink_to(install.ROOT / name, target_is_directory=True)
            with patch.object(install, "ROOT", root), patch.object(sys, "argv", self.args + list(extra)), \
                    patch("shutil.which", return_value="tool"), patch("subprocess.run", side_effect=self.cli):
                install.main()
            folder = root / ".install/mi-wizard"
            if "--check" in extra:
                self.assertFalse(folder.exists())
                return
            self.assertIn("agent-bricks-mi-wizard", (folder / "app/jobs/start_agent.py").read_text())
            self.assertIn("sandbox.mi_wizard", (folder / "app/app.yaml").read_text())
            self.assertIn(self.owner, (folder / "app/app.yaml").read_text())
            self.assertFalse((folder / "agent/.venv").exists())
            self.assertNotRegex("\n".join(self.sql), r"__[A-Z_]+__")

    def test_private_install(self):
        self.run_install()
        statements = "\n".join(self.sql)
        self.assertIn("SET ROW FILTER sandbox.mi_wizard.fn_artifact_access", statements)
        self.assertIn("SET MASK sandbox.mi_wizard.mask_salary", statements)
        self.assertNotIn("TO `artifact-wizard-consumers`", statements)
        self.assertNotIn("TO `account users`", statements)

    def test_group_grants_after_policy(self):
        self.run_install("--team", "--abac")
        statements = "\n".join(self.sql)
        self.assertLess(statements.index("CREATE OR REPLACE POLICY wizard_salary"),
                        statements.index("GRANT SELECT ON TABLE sandbox.mi_wizard.hr_dataset"))
        self.assertNotIn("SET MASK sandbox.mi_wizard.mask_salary", statements)
        self.assertNotIn("artifact_versions TO `artifact-wizard-consumers`", statements)
        self.assertTrue(any(cmd[1:3] == ("apps","update-permissions") for cmd in self.commands))

    def test_check_does_not_deploy(self):
        self.run_install("--check")
        self.assertFalse(self.sql)
        self.assertFalse(any("deploy" in cmd or "create-project" in cmd for cmd in self.commands))

    def test_wrong_workspace(self):
        self.args[self.args.index("--workspace")+1] = "https://another.example"
        with self.assertRaisesRegex(RuntimeError, "no coincide"):
            self.run_install()
        self.assertFalse(self.sql)

    def test_invalid_identifier(self):
        with self.assertRaisesRegex(RuntimeError, "identificadores"):
            self.run_install("--schema", "invalid.identifier")
        self.assertFalse(self.commands)
