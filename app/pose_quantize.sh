#!/bin/sh
# Run from the board's benchmark directory after building ncnn with INT8 tools.
set -eu

if [ "$#" -ne 3 ]; then
    echo 'usage: pose_quantize.sh WIDTH HEIGHT CALIBRATION_LIST' >&2
    exit 2
fi

width=$1
height=$2
list=$3
tools=./install/bin
base=yolov8n_pose
output=pose-int8-${width}x${height}

if [ ! -s pose-opt.param ] || [ ! -s pose-opt.bin ]; then
    "$tools/ncnnoptimize" "$base.ncnn.param" "$base.ncnn.bin" pose-opt.param pose-opt.bin 0
fi

"$tools/ncnn2table" pose-opt.param pose-opt.bin "$list" "$output.table" \
    'mean=[0,0,0]' 'norm=[0.0039215686,0.0039215686,0.0039215686]' \
    "shape=[$width,$height,3]" pixel=RGB thread=2 method=kl
"$tools/ncnn2int8" pose-opt.param pose-opt.bin "$output.param" "$output.bin" "$output.table"
