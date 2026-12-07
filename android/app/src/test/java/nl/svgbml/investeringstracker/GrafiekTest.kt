package nl.svgbml.investeringstracker

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class GrafiekTest {
    @Test fun uitdunnen() {
        val v = List(170) { it.toDouble() }
        val u = Grafiek.uitdunnen(v)
        assertEquals(60, u.size)
        assertEquals(0.0, u.first(), 0.0)
        assertEquals(169.0, u.last(), 0.0)
        assertTrue(u.zipWithNext().all { (a, b) -> b > a })
        assertEquals(listOf(1.0, 2.0), Grafiek.uitdunnen(listOf(1.0, 2.0)))
    }

    @Test fun gladDoorAllePunten() {
        val p = listOf(Pt(0f, 10f), Pt(10f, 0f), Pt(20f, 5f), Pt(30f, 5f))
        val b = Grafiek.glad(p)
        assertEquals(3, b.size)
        assertEquals(p.drop(1), b.map { it.p })
        // De controlepunten blijven tussen hun twee punten: geen uitschieters boven of onder de lijn
        b.forEachIndexed { i, x ->
            val lo = minOf(p[i].y, p[i + 1].y)
            val hi = maxOf(p[i].y, p[i + 1].y)
            assertTrue(x.c1.y in lo..hi && x.c2.y in lo..hi)
            assertTrue(x.c1.x in p[i].x..p[i + 1].x && x.c2.x in p[i].x..p[i + 1].x)
        }
        assertEquals(0, Grafiek.glad(listOf(Pt(0f, 0f))).size)
    }

    @Test fun rechteLijnBlijftRecht() {
        val b = Grafiek.glad(listOf(Pt(0f, 0f), Pt(10f, 10f)))
        assertEquals(1, b.size)
        assertEquals(b[0].c1.x, b[0].c1.y, 1e-4f)
        assertEquals(b[0].c2.x, b[0].c2.y, 1e-4f)
    }
}
