package nl.svgbml.investeringstracker

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.time.LocalDate

class NotatieTest {
    @Test fun bedrag() {
        assertEquals("€ 1.728", Notatie.bedrag(1728.4))
        assertEquals("€ 12.345.679", Notatie.bedrag(12_345_678.9))
        assertEquals("€ 0", Notatie.bedrag(0.2))
        assertEquals("€ 1,84", Notatie.bedragCenten(1.84))
    }

    @Test fun pijltjes() {
        assertEquals(Pct("▲ 2,40%", Richting.OP), Notatie.pct(0.024))
        assertEquals(Pct("▼ 1,61%", Richting.NEER), Notatie.pct(-0.0161))
        assertEquals(Pct("0,00%", Richting.GEEN), Notatie.pct(0.0))
        assertEquals(Pct("0,00%", Richting.GEEN), Notatie.pct(-0.00001))
        assertEquals(Pct("–", Richting.GEEN), Notatie.pct(null))
    }

    @Test fun tijdEnDatum() {
        assertEquals("16:20", Notatie.tijd("2026-12-07T16:20:31"))
        assertEquals("–", Notatie.tijd(null))
        assertEquals("12 feb.", Notatie.datumKort("2027-02-12"))
        assertEquals("3 mei", Notatie.datumKort("2027-05-03"))
    }

    @Test fun aftellen() {
        assertEquals("5" to " dagen", Notatie.aftellen(5))
        assertEquals("1" to " dag", Notatie.aftellen(1))
        assertEquals("" to "vandaag", Notatie.aftellen(0))
        assertEquals(3, Notatie.dagenTot("2027-02-02", LocalDate.parse("2027-01-30")))
        assertEquals(1, Notatie.dagenTot("2028-03-01", LocalDate.parse("2028-02-29")))
        assertNull(Notatie.dagenTot("onzin", LocalDate.parse("2027-01-30")))
    }
}
