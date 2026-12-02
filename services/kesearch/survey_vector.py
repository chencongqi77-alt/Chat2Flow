"""Read horizontal taxonomy trees from the boxes and connectors drawn in a PDF."""
from collections import defaultdict


def _point(matrix, x, y):
    a, b, c, d, e, f = matrix
    return a * x + c * y + e, b * x + d * y + f


def _contains(box, point, margin=0):
    l, b, r, t = box
    x, y = point
    return l - margin <= x <= r + margin and b - margin <= y <= t + margin


def _connected_cells(boxes, segments, fragments):
    # Every box must be reachable through a printed edge. A crossing, missing port,
    # overlapping label or second parent is grounds to try a different reader.
    if not 3 <= len(boxes) <= 240:
        return None
    children = defaultdict(list)
    parents = {}
    for a, b in segments:
        start, end = sorted((a, b))
        left = [i for i, box in enumerate(boxes)
                if abs(start[0] - box[2]) <= 1 and box[1] <= start[1] <= box[3]]
        right = [i for i, box in enumerate(boxes)
                 if abs(end[0] - box[0]) <= 1 and box[1] <= end[1] <= box[3]]
        if not left and not right:
            continue
        if len(left) != 1 or len(right) != 1:
            return None
        parent, child = left[0], right[0]
        if boxes[parent][2] >= boxes[child][0] or child in parents:
            return None
        parents[child] = parent
        children[parent].append(child)
    roots = set(range(len(boxes))) - parents.keys()
    if len(roots) != 1:
        return None

    labels = defaultdict(list)
    for text, start, last in fragments:
        indices = [i for i, box in enumerate(boxes) if _contains(box, start)]
        # pypdf sometimes reports the transform after TeX restores the graphics
        # state. In that case use the position of the actual text-show operator.
        if not indices and last:
            indices = [i for i, box in enumerate(boxes) if _contains(box, last)]
        if len(indices) > 1:
            return None
        if indices:
            labels[indices[0]].append(text)
    if len(labels) != len(boxes):
        return None
    for group in children.values():
        group.sort(key=lambda i: -boxes[i][3])
    return roots.pop(), children, [" ".join(labels[i]) for i in range(len(boxes))]


def vector_cells(page, bbox):
    if page.rotation or page.cropbox != page.mediabox:
        return None
    box = page.mediabox
    region = (box.left + box.width * bbox[0] / 1000, box.top - box.height * bbox[3] / 1000,
              box.left + box.width * bbox[2] / 1000, box.top - box.height * bbox[1] / 1000)
    boxes, edges, fragments = [], [], []
    points = []
    closed = curved = False
    last_text = None

    def visit_op(op, args, cm, tm):
        nonlocal closed, curved, last_text
        if op in (b"Tj", b"TJ"):
            last_text = _point(cm, tm[4], tm[5])
        elif op == b"re":
            x, y, w, h = args
            points.extend((_point(cm, x, y), _point(cm, x + w, y + h)))
            closed = True
        elif op == b"h":
            closed = True
        elif op in (b"m", b"l", b"c", b"v", b"y") and not closed:
            points.append(_point(cm, *args[-2:]))
            curved |= op in (b"c", b"v", b"y")
        elif op in (b"S", b"s", b"f", b"f*", b"B", b"B*", b"b", b"b*", b"n"):
            if points and op != b"n" and all(_contains(region, p, .01 * min(box.width, box.height)) for p in points):
                if closed or op in (b"s", b"b", b"b*"):
                    xs, ys = zip(*points)
                    bounds = min(xs), min(ys), max(xs), max(ys)
                    if bounds[2] - bounds[0] > 4 and bounds[3] - bounds[1] > 4 and bounds not in boxes:
                        boxes.append(bounds)
                elif not curved and op == b"S" and len(points) >= 2:
                    edges.append((points[0], points[-1]))
            points.clear()
            closed = curved = False

    def visit_text(text, cm, tm, font, size):
        text = " ".join(text.split())
        if text:
            fragments.append((text, _point(cm, tm[4], tm[5]), last_text))

    page.extract_text(visitor_operand_before=visit_op, visitor_text=visit_text)
    return _connected_cells(boxes, edges, fragments)
