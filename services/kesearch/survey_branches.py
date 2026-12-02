"""Select the branches of a synthesized map after matching papers to their original topics."""
from collections import defaultdict


MAX_SUBTOPICS = 8


def literature_branches(nodes):
    # A flat checkpoint can list a child before its parent. Follow the edges and
    # keep source order among siblings regardless of the order of the records.
    outline = defaultdict(list)
    for node in nodes:
        outline[node["parentId"]].append(node["id"])
    topics = {n["id"]: dict(n, evidence=list(n["evidence"])) for n in nodes}
    papers = {n["id"]: {p["referenceId"]: p for p in n["papers"]} for n in nodes}
    studies = {}

    def fold_into(parent, child):
        for evidence in topics[child]["evidence"]:
            if evidence not in topics[parent]["evidence"]:
                topics[parent]["evidence"].append(evidence)
        for rid, paper in papers[child].items():
            current = papers[parent].get(rid)
            # Keep a card together with the passage supporting its findings.
            if current is None or (paper.get("findings") and not current.get("findings")):
                papers[parent][rid] = paper

    # A review note can restate its own chapter. Merge that occurrence before
    # counting siblings, and keep its studies and its distinct subdivisions.
    children = defaultdict(list)
    sibling_labels = {}
    def place(nid, parent):
        label = topics[nid]["label"].casefold()
        if parent is not None and topics[parent]["label"].casefold() == label:
            owner = parent
        else:
            owner = sibling_labels.setdefault((parent, label), nid)
        if owner == nid:
            children[parent].append(nid)
        else:
            fold_into(owner, nid)
        for child in outline[nid]:
            place(child, owner)

    for root in outline[None]:
        place(root, None)

    def limit(siblings, parent):
        if len(siblings) <= MAX_SUBTOPICS:
            return siblings
        # Prefer branches that bring distinct studies into the overview. Break
        # ties in source order and display the selected branches in that order.
        covered, keep = set(), set()
        for _ in range(MAX_SUBTOPICS):
            best = max((nid for nid in siblings if nid not in keep),
                       key=lambda nid: (len(studies[nid] - covered), len(studies[nid])))
            covered.update(studies[best])
            keep.add(best)
        if parent is not None:
            # A common, grounded ancestor can still show the overflow's papers.
            # There is no such category for unrelated top-level branches.
            folded = [nid for nid in reversed(siblings) if nid not in keep]
            while folded:
                nid = folded.pop()
                fold_into(parent, nid)
                folded.extend(reversed(children[nid]))
        return [nid for nid in siblings if nid in keep]

    def visit(nid):
        branches = [child for child in children[nid] if visit(child)]
        if len(branches) == 1:
            child = branches[0]
            fold_into(nid, child)
            branches = children[child]
        children[nid] = limit(branches, nid)
        studies[nid] = set(papers[nid]).union(*(studies[c] for c in children[nid]))
        return bool(studies[nid])

    roots = [nid for nid in children[None] if visit(nid)]
    if len(roots) == 1 and children[roots[0]] and not papers[roots[0]]:
        # The displayed survey title already supplies the common root.
        roots = children[roots[0]]

    def emit(nid, parent):
        yield dict(topics[nid], parentId=parent, papers=list(papers[nid].values()))
        for child in children[nid]:
            yield from emit(child, nid)

    return [node for root in limit(roots, None) for node in emit(root, None)]
