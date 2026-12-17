import unittest

from ibc_rescue_cli import bech32_decode, build_unwind_cli, convert_bech32, ibc_denom_hash


class TestIbcRescueCli(unittest.TestCase):
    def test_bech32_roundtrip_and_convert(self) -> None:
        luxa_addr = "luxa1z4jpt568npsvpass9f93m0v3edn9f6h8nksfaz"
        hrp, words = bech32_decode(luxa_addr)
        self.assertEqual(hrp, "luxa")
        self.assertTrue(len(words) > 0)

        cosmos_addr = convert_bech32(luxa_addr, "cosmos")
        self.assertTrue(cosmos_addr.startswith("cosmos1"))
        self.assertEqual(convert_bech32(cosmos_addr, "luxa"), luxa_addr)

    def test_ibc_denom_hash(self) -> None:
        # Known ATOM on Osmosis (channel-0 / uatom)
        h = ibc_denom_hash("transfer/channel-0", "uatom")
        self.assertEqual(
            h,
            "ibc/27394FB092D2ECCD56123C74F36E4C1F926001CEADA9CA97EA622B25F41E5EB2",
        )

    def test_build_unwind_cli(self) -> None:
        cmd = build_unwind_cli(
            daemon="osmosisd",
            chain_id="osmosis-1",
            port_id="transfer",
            channel_id="channel-111100",
            receiver="luxa1z4jpt568npsvpass9f93m0v3edn9f6h8nksfaz",
            amount="1000500000",
            ibc_denom="ibc/8965A5",
        )
        self.assertIn("osmosisd tx ibc-transfer transfer transfer channel-111100", cmd)
        self.assertIn("1000500000ibc/8965A5", cmd)
        self.assertIn("--chain-id osmosis-1", cmd)


if __name__ == "__main__":
    unittest.main()
