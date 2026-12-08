package nl.svgbml.investeringstracker

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.view.View
import android.widget.FrameLayout
import androidx.test.core.app.ApplicationProvider
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File

/**
 * Tekent alle widgets naar png in build/voorbeelden, op een typische grootte (Pixel-achtig scherm), met en zonder
 * bedragen. Geen controle op pixels: dit is om te kijken. Draait alleen met -Pvoorbeelden.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class VoorbeeldTest {
    private val ctx: android.content.Context = ApplicationProvider.getApplicationContext()
    private val maat = mapOf(110f to 110f to (80f to 80f), 240f to 110f to (190f to 80f), 240f to 240f to (190f to 190f), 500f to 110f to (390f to 80f), 500f to 240f to (390f to 190f))

    @Test fun teken() {
        if (System.getProperty("voorbeelden") == null) return
        val uit = File(System.getProperty("voorbeelden")!!).apply { mkdirs() }
        val reeks = List(60) { i -> 50 + 30 * Math.sin(i / 7.0) + i * .6 }.let { v -> val lo = v.min(); val hi = v.max(); v.map { (it - lo) / (hi - lo) * 100 } }
        // 65 handelsdagen tot en met maandag 7 december, voor het dagenraster
        val dagen = generateSequence(java.time.LocalDate.of(2026, 12, 7)) { it.minusDays(1) }.filter { it.dayOfWeek.value <= 5 }.take(65).toList().reversed()
            .mapIndexed { i, d -> kotlinx.serialization.json.JsonArray(listOf(kotlinx.serialization.json.JsonPrimitive(d.toString()), kotlinx.serialization.json.JsonPrimitive(Math.sin(i * 1.7) * .009 + Math.cos(i * .6) * .005))) }
        val met = Kort.lees(KortTest.VOORBEELD).copy(reeks = reeks, dagen = dagen)
        val zonder = met.copy(waarde = null, rekening = null, vandaag = null, div = met.div?.copy(eur = null), maand = met.maand?.copy(totaal = null, lijst = met.maand!!.lijst.map { it.copy(eur = null) }))
        val s = Stand(worker = "https://w.example", code = "a".repeat(32))
        for ((naam, st) in listOf("met" to s.copy(kort = met), "zonder" to s.copy(kort = zonder, fout = "x"), "koppel" to s.copy(ingetrokken = true, kort = met))) {
            for (soort in Soort.entries) {
                val (w, h) = maat.getValue(soort.refW to soort.refH)
                val d = ctx.resources.displayMetrics.density
                val pw = (w * d).toInt(); val ph = (h * d).toInt()
                val v = Widgets.bouw(ctx, soort, st, w, h).apply(ctx, FrameLayout(ctx))
                v.measure(View.MeasureSpec.makeMeasureSpec(pw, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(ph, View.MeasureSpec.EXACTLY))
                v.layout(0, 0, pw, ph)
                val bmp = Bitmap.createBitmap(pw + 40, ph + 40, Bitmap.Config.ARGB_8888)
                val c = Canvas(bmp)
                c.drawColor(Color.parseColor("#3A6B8C"))
                c.translate(20f, 20f)
                v.draw(c)
                File(uit, "${soort.name}-$naam.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
            }
        }
    }
}
