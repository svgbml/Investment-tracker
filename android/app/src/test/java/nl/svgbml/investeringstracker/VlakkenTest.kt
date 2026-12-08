package nl.svgbml.investeringstracker

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class VlakkenTest {
    @Test fun boomVultHetVakPreciesEnNaarGewicht() {
        val g = listOf(.4, .2, .15, .1, .1, .05)
        val v = Vak(0f, 0f, 500f, 240f)
        val r = Vlakken.boom(g, v)
        assertEquals(g.size, r.size)
        assertEquals(500f * 240f, r.sumOf { (it.w * it.h).toDouble() }.toFloat(), 1f)
        r.zip(g).forEach { (x, w) -> assertEquals(w, x.w * x.h / (500.0 * 240.0), 1e-4) }
        r.forEach { assertTrue(it.l >= 0f && it.t >= 0f && it.r <= 500.001f && it.b <= 240.001f) }
        // Geen overlap: de som van de vlakken is het vak, en elk paar overlapt niet
        for (i in r.indices) for (j in i + 1 until r.size) {
            val a = r[i]; val b = r[j]
            val ov = maxOf(0f, minOf(a.r, b.r) - maxOf(a.l, b.l)) * maxOf(0f, minOf(a.b, b.b) - maxOf(a.t, b.t))
            assertTrue("overlap $i en $j", ov < .01f)
        }
    }

    @Test fun boomRandgevallen() {
        assertTrue(Vlakken.boom(emptyList(), Vak(0f, 0f, 1f, 1f)).isEmpty())
        assertEquals(listOf(Vak(0f, 0f, 10f, 5f)), Vlakken.boom(listOf(3.0), Vak(0f, 0f, 10f, 5f)))
        assertEquals(2, Vlakken.boom(listOf(0.0, 0.0), Vak(0f, 0f, 10f, 5f)).size)
    }

    @Test fun kalenderBegintOpMaandag() {
        assertEquals(1 to 31, Vlakken.kalender(2026, 12))   // 1 december 2026 is een dinsdag
        assertEquals(6 to 28, Vlakken.kalender(2026, 2))    // 1 februari 2026 is een zondag
        assertEquals(5, Vlakken.weken(1, 31)); assertEquals(5, Vlakken.weken(6, 28)); assertEquals(4, Vlakken.weken(0, 28))
        assertEquals(2026 to 12, Vlakken.maandVan("2026-12")); assertEquals(null, Vlakken.maandVan("x"))
    }
}
