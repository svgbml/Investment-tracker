package nl.svgbml.investeringstracker

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class KortTest {
    @Test fun leestEenAntwoordMetBedragen() {
        val k = Kort.lees(VOORBEELD)
        assertEquals(1728.4, k.waarde!!, 0.0)
        assertEquals(-0.0161, k.vandaagPct!!, 0.0)
        assertEquals(listOf("TSLA", "NVDA", "AAPL", "ASML"), k.lijst.map { it.tk })
        assertEquals(listOf("NVDA", "AAPL", "MSFT"), k.stijgers.map { it.tk })
        assertEquals(listOf("TSLA", "ASML", "AMZN"), k.dalers.map { it.tk })
        assertEquals(1800.0, k.bedrag!!, 0.0)
        assertEquals(Index(0.0042, "2026-12-04"), k.sp)
        assertEquals(Dividend("AAPL", "2027-02-12", 5, 1.84), k.div)
        assertEquals(4, k.reeks.size)
        assertTrue(k.metBedragen)
    }

    @Test fun leestEenAntwoordZonderBedragen() {
        val k = Kort.lees("""{"ok":true,"waarde":null,"rekening":null,"vandaag":null,"vandaagPct":0.012,"weekPct":null,"bewegers":[],"div":{"tk":"KO","dag":"2027-01-02","dagen":1,"eur":null},"reeks":[],"pad":"","nieuw":"veld"}""")
        assertNull(k.waarde)
        assertFalse(k.metBedragen)
        assertNull(k.div!!.eur)
        assertNull(k.weekPct)
        assertTrue(k.lijst.isEmpty())
    }

    @Test fun jijTegenDeMarktOpDezelfdeDag() {
        val k = Kort.lees(VOORBEELD)
        // De S&P is van vrijdag 4 december: dan telt jouw resultaat van die dag, niet dat van vandaag
        val v = k.markt!!
        assertEquals("2026-12-04", v.dag); assertFalse(v.vandaag)
        assertEquals(0.0071, v.jij, 0.0); assertEquals(0.29, v.punten, 1e-9)
        val nu = Kort.lees("""{"gemeten":"2026-12-04T21:50:00","vandaagPct":0.01,"sp":{"pct":0.004,"dag":"2026-12-04"}}""").markt!!
        assertTrue(nu.vandaag); assertEquals(0.01, nu.jij, 0.0)
        assertNull(Kort.lees("""{"sp":{"pct":0.004,"dag":"2026-01-01"},"dagen":[]}""").markt)
    }

    @Test fun heatmapEnMaand() {
        val k = Kort.lees(VOORBEELD)
        assertEquals(10, k.heat.size)
        assertNull(k.heat.first { it.tk == "O" }.pct)
        assertEquals(20, k.dagReeks.size)
        assertEquals(4, k.maand!!.lijst.size)
        assertEquals(5.46, k.maand!!.totaal!!, 0.0)
        assertTrue(Kort.lees("""{}""").heat.isEmpty())
    }

    @Test fun jaarTopSpreidingEnNieuws() {
        val k = Kort.lees(VOORBEELD)
        assertEquals(2026, k.jaar!!.jaar); assertEquals(0.118, k.jaar!!.sp!!.pct, 0.0)
        assertEquals(Top(-0.032, "2026-11-18"), k.top)
        assertEquals("Technology" to 0.41, k.delen(false).first())
        assertEquals(3, k.delen(true).size)
        assertEquals("ASML", k.nieuws!!.tk)
        assertTrue(Kort.lees("""{}""").delen(false).isEmpty())
    }

    @Test fun bijdrageIsGewichtMaalBeweging() {
        val b = Kort.lees(VOORBEELD).bijdrage
        assertEquals(6, b.size)
        assertEquals("NVDA", b[0].first); assertEquals(0.24 * 0.0241, b[0].second, 1e-12)
        assertTrue(b.none { it.first == "O" })   // onbekende beweging telt niet
        assertEquals("+0,58 pt", Tekenen.punten(0.0058)); assertEquals("−0,19 pt", Tekenen.punten(-0.0019))
    }

    @Test fun alsAllesStijgtToch3Dalers() {
        val k = Kort.lees("""{"stijgers":[["A",0.06],["B",0.05],["C",0.04]],"dalers":[["F",0.01],["E",0.02],["D",0.03]]}""")
        assertEquals(listOf("F", "E", "D"), k.dalers.map { it.tk })
        assertNull(k.sp)
    }

    @Test fun eenOudereWorkerZonderLijstenEnZonderSaldo() {
        val k = Kort.lees("""{"waarde":10.5,"bewegers":[["A",0.02],["B",-0.01],["C",0.01]]}""")
        assertEquals(listOf("A", "C"), k.stijgers.map { it.tk })
        assertEquals(listOf("B"), k.dalers.map { it.tk })
        assertEquals(10.5, k.bedrag!!, 0.0)
    }

    @Test fun zonderDividend() {
        assertNull(Kort.lees("""{"div":null}""").div)
    }

    companion object {
        const val VOORBEELD = """{"ok":true,"tekst":"€ 1.728  −1,61%","gemeten":"2026-12-07T16:20:00","waarde":1728.4,"rekening":1800,"vandaag":-28.3,
            "vandaagPct":-0.0161,"weekPct":0.024,"bewegers":[["TSLA",-0.0215],["NVDA",0.0241],["AAPL",0.011],["ASML",-0.0102]],
            "stijgers":[["NVDA",0.0241],["AAPL",0.011],["MSFT",0.0042]],"dalers":[["TSLA",-0.0215],["ASML",-0.0102],["AMZN",-0.0031]],
            "sp":{"pct":0.0042,"dag":"2026-12-04"},
            "posities":[["NVDA",0.24,0.0241],["AAPL",0.17,0.011],["VUAG",0.15,0.0005],["MSFT",0.11,0.0042],["TSLA",0.09,-0.0215],["ASML",0.08,-0.0102],
              ["AMZN",0.06,-0.0031],["KO",0.04,0.0018],["O",0.03,null],["SHOP",0.03,0.031]],
            "dagen":[["2026-11-09",0.004],["2026-11-10",-0.008],["2026-11-11",0.012],["2026-11-12",0.003],["2026-11-13",-0.002],["2026-11-16",0.009],
              ["2026-11-17",0.005],["2026-11-18",-0.014],["2026-11-19",0.007],["2026-11-20",0.002],["2026-11-23",0.016],["2026-11-24",-0.005],
              ["2026-11-25",0.003],["2026-11-26",0.008],["2026-11-27",-0.003],["2026-11-30",0.006],["2026-12-01",0.011],["2026-12-02",-0.009],
              ["2026-12-04",0.0071],["2026-12-07",-0.0161]],
            "maand":{"maand":"2026-12","lijst":[{"tk":"KO","dag":"2026-12-03","eur":0.97},{"tk":"AAPL","dag":"2026-12-10","eur":1.84},
              {"tk":"MSFT","dag":"2026-12-15","eur":2.1},{"tk":"O","dag":"2026-12-22","eur":0.55}],"totaal":5.46},
            "jaar":{"jaar":2026,"pct":0.142,"sp":{"pct":0.118,"dag":"2026-12-04"}},"top":{"pct":-0.032,"dag":"2026-11-18"},
            "spreiding":{"sector":[["Technology",0.41],["Fondsen",0.23],["Consumer Cyclical",0.17],["Overig",0.19]],"land":[["US",0.62],["Fondsen",0.23],["NL",0.15]]},
            "nieuws":{"tk":"ASML","t":"2026-12-07T14:05:00","kop":"ASML levert eerste nieuwe machine aan klant in Azië","bron":"Voorbeeld"},
            "koersen":"x","lijn":[1,2],"reeks":[0,100,40.5,60],"pad":"M0 50","vlak":"","kleur":"#FFF0735F","dividend":"AAPL 12 feb.",
            "div":{"tk":"AAPL","dag":"2027-02-12","dagen":5,"eur":1.84}}"""
    }
}
