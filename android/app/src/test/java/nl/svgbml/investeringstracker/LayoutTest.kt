package nl.svgbml.investeringstracker

import android.widget.FrameLayout
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Elke widget moet op elk formaat zonder fout opblazen, met en zonder bedragen, en in de lege toestanden. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class LayoutTest {
    private val ctx: android.content.Context = ApplicationProvider.getApplicationContext()
    private val maten = listOf(110f to 110f, 240f to 110f, 240f to 240f, 500f to 110f, 500f to 240f, 70f to 40f)

    private fun opblazen(soort: Soort, s: Stand) {
        for ((w, h) in maten) {
            val rv = Widgets.bouw(ctx, soort, s, w * .7f, h * .7f)
            assertNotNull(soort.name + " op " + w + "x" + h, rv.apply(ctx, FrameLayout(ctx)))
        }
    }

    private val met = Kort.lees(KortTest.VOORBEELD)
    private val zonder = Kort.lees("""{"vandaagPct":0,"bewegers":[["X",0.01]],"reeks":[50],"div":null}""")
    private val gekoppeld = Stand(worker = "https://w.example", code = "a".repeat(32))

    @Test fun metBedragen() = Soort.entries.forEach { opblazen(it, gekoppeld.copy(kort = met)) }

    @Test fun zonderBedragenEnLeeg() = Soort.entries.forEach { opblazen(it, gekoppeld.copy(kort = zonder, fout = "Geen verbinding")) }

    @Test fun ingetrokkenEnNietGekoppeld() = Soort.entries.forEach {
        opblazen(it, gekoppeld.copy(kort = met, ingetrokken = true))
        opblazen(it, Stand())
    }
}
