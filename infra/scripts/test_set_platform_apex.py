import unittest

import set_platform_apex as apex


class SetPlatformApexTests(unittest.TestCase):
    def test_rewrites_hostnames_without_touching_lookalikes(self):
        text = (
            'AGENTPORT_ISSUER = "https://agentport.naelao.com"\nzone_name = "naelao.com"\n'
            'PORTAL_ORIGIN = "https://portal.staging.naelao.app"\nname = "naelao-marketplace.pages.dev"\n'
            'PLATFORM_APEX = "naelao.com"\nnotnaelao.com xnaelao.app\n'
        )
        result = apex.rewrite(text, "example.org", "example.page")
        self.assertIn("https://agentport.example.org", result)
        self.assertIn('zone_name = "example.org"', result)
        self.assertIn("https://portal.staging.example.page", result)
        self.assertIn('PLATFORM_APEX = "example.org"', result)
        self.assertIn("naelao-marketplace.pages.dev", result)
        self.assertIn("notnaelao.com xnaelao.app", result)

    def test_default_apex_is_a_no_op(self):
        text = 'vars = { PLATFORM_APEX = "naelao.com", PORTAL_APEX = "naelao.app" }'
        self.assertEqual(apex.rewrite(text, apex.DEFAULT_APEX, apex.DEFAULT_PORTAL_APEX), text)

    def test_validates_hostnames(self):
        self.assertTrue(apex.HOSTNAME.fullmatch("example.com"))
        self.assertFalse(apex.HOSTNAME.fullmatch("https://example.com"))
        self.assertFalse(apex.HOSTNAME.fullmatch("Example.com"))


if __name__ == "__main__":
    unittest.main()
