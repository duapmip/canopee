// Orthographic projection onto a horizontal surface. Pixel indices denote centres.
// Fill each triangle independently: overlapping roofs and crowns form a union.
#include <math.h>
#include <stdint.h>
#include <string.h>

void shade(const float *triangles, int count, double dx, double dy, double west,
           double north, double step, int width, int height, uint8_t *mask) {
    for (int i = 0; i < count; ++i) {
        double x[3], y[3];
        for (int j = 0; j < 3; ++j) {
            const float *p = triangles + 9*i + 3*j;
            x[j] = (p[0] + dx*p[2] - west)/step - .5;
            y[j] = (north - p[1] - dy*p[2])/step - .5;
        }
        int first = fmax(0, ceil(fmin(y[0], fmin(y[1], y[2]))));
        int end = fmin(height, ceil(fmax(y[0], fmax(y[1], y[2]))));
        for (int row = first; row < end; ++row) {
            double crossings[3];
            int hits = 0;
            for (int j = 0; j < 3; ++j) {
                int k = (j+1)%3;
                if ((y[j] <= row && row < y[k]) || (y[k] <= row && row < y[j]))
                    crossings[hits++] = x[j] + (row-y[j])*(x[k]-x[j])/(y[k]-y[j]);
            }
            if (hits != 2) continue;
            int a = fmax(0, ceil(fmin(crossings[0], crossings[1])));
            int b = fmin(width, ceil(fmax(crossings[0], crossings[1])));
            if (a < b) memset(mask + row*width + a, 1, b-a);
        }
    }
}
