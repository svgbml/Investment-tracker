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
        assertEquals(listOf("NVDA", "AAPL"), k.stijgers.map { it.tk })
        assertEquals(listOf("TSLA", "ASML"), k.dalers.map { it.tk })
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

    @Test fun zonderDividend() {
        assertNull(Kort.lees("""{"div":null}""").div)
    }

    companion object {
        const val VOORBEELD = """{"ok":true,"tekst":"€ 1.728  −1,61%","gemeten":"2026-12-07T16:20:00","waarde":1728.4,"rekening":1800,"vandaag":-28.3,
            "vandaagPct":-0.0161,"weekPct":0.024,"bewegers":[["TSLA",-0.0215],["NVDA",0.0241],["AAPL",0.011],["ASML",-0.0102]],
            "koersen":"x","lijn":[1,2],"reeks":[0,100,40.5,60],"pad":"M0 50","vlak":"","kleur":"#FFF0735F","dividend":"AAPL 12 feb.",
            "div":{"tk":"AAPL","dag":"2027-02-12","dagen":5,"eur":1.84}}"""
    }
}
