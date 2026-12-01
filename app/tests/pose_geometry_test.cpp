#include "pose_geometry.h"
#include <cassert>
#include <cmath>
#include <iostream>

void near(float value, float expected)
{
    assert(std::abs(value - expected) < 0.002f);
}

int main()
{
    for (const auto& size : {std::make_pair(320, 240), std::make_pair(1280, 720),
                             std::make_pair(1920, 1080), std::make_pair(1080, 1920),
                             std::make_pair(1001, 777)})
    {
        PoseLetterbox transform(size.first, size.second, 160, 128);
        const auto corner = transform.to_image(float(transform.left), float(transform.top));
        near(corner.first, 0); near(corner.second, 0);
        const auto far = transform.to_image(float(transform.left + transform.resized_width),
                                             float(transform.top + transform.resized_height));
        near(far.first, float(size.first)); near(far.second, float(size.second));
        const auto center = transform.to_image(transform.left + transform.resized_width / 2.f,
                                               transform.top + transform.resized_height / 2.f);
        near(center.first, size.first / 2.f); near(center.second, size.second / 2.f);
    }
    PoseLetterbox low(320, 240, 160, 128), hd(1280, 720, 160, 128);
    near(low.input_span(15, 0), hd.input_span(60, 0));
    near(hd.input_span(60, 0), 7.5f);
    bool rejected = false;
    try { PoseLetterbox invalid(0, 720, 160, 128); }
    catch (const std::runtime_error&) { rejected = true; }
    assert(rejected);
    std::cout << "Letterbox inverse mapping and scale-invariant confidence gate passed\n";
}
