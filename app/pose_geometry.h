#pragma once
#include <algorithm>
#include <cmath>
#include <stdexcept>
#include <utility>

struct PoseLetterbox
{
    int image_width, image_height, resized_width, resized_height, left, top;
    PoseLetterbox(int image_w, int image_h, int input_w, int input_h)
        : image_width(image_w), image_height(image_h)
    {
        if (image_w <= 0 || image_h <= 0 || input_w <= 0 || input_h <= 0)
            throw std::runtime_error("Invalid image geometry");
        const float scale = std::min(float(input_w) / image_w, float(input_h) / image_h);
        resized_width = std::max(1, int(std::round(image_w * scale)));
        resized_height = std::max(1, int(std::round(image_h * scale)));
        left = (input_w - resized_width) / 2;
        top = (input_h - resized_height) / 2;
    }
    std::pair<float, float> to_image(float x, float y) const
    {
        return {(x - left) * image_width / resized_width,
                (y - top) * image_height / resized_height};
    }
    float input_span(float dx, float dy) const
    {
        return std::hypot(dx * resized_width / image_width, dy * resized_height / image_height);
    }
};
