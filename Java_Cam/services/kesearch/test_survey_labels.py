import unittest

from survey_labels import SurveyLabelFormatter, survey_topic


class SurveyLabelTests(unittest.TestCase):
    def test_uppercase_headings_and_title_case_headings_share_a_style(self):
        display = SurveyLabelFormatter()
        cases = {
            "CHATGPT: ARCHITECTURE AND FUNCTIONALITY": "ChatGPT: Architecture and Functionality",
            "CHATGPT AND LLM APPLICATIONS": "ChatGPT and LLM Applications",
            "CHATGPT and LLM APPLICATIONS": "ChatGPT and LLM Applications",
            "Challenges And Ethical Considerations": "Challenges and Ethical Considerations",
            "DATASETS FOR PRE-TRAINING": "Datasets for Pre-Training",
            "Pre-Training, Training and Fine Tuning": "Pre-Training, Training and Fine Tuning",
            "state-of-the-art approaches to LLMs (§4.2) [74]": "State-of-the-Art Approaches to LLMs (§4.2) [74]",
            "A TAXONOMY: ON LANGUAGE MODELS": "A Taxonomy: On Language Models",
            "VARIOUS DATASET OF LLM": "Various Dataset of LLM",
            "ChatGpt and OpenAi APIs": "ChatGPT and OpenAI APIs",
        }
        for source, expected in cases.items():
            with self.subTest(source=source):
                self.assertEqual(display(source), expected)
                self.assertEqual(display(expected), expected)

    def test_original_casing_of_scientific_names_identifiers_and_math(self):
        display = SurveyLabelFormatter()
        for source, expected in [
            ("a survey of Escherichia coli and E. coli", "A Survey of Escherichia coli and E. coli"),
            ("基于 LLMs 的检索 (§3.1) [15–17]", "基于 LLMs 的检索 (§3.1) [15–17]"),
            ("training on NaCl, pH, t = x and $a+b$",
             "Training on NaCl, pH, t = x and $a+b$"),
            ("results for gpt-4o-mini and scRNA-seq", "Results for GPT-4o-mini and scRNA-seq"),
            ("why `run_model(x)` and GPT-4 matter", "Why `run_model(x)` and GPT-4 Matter"),
            ("études: naïve Bayes", "études: naïve Bayes"),
        ]:
            with self.subTest(source=source):
                self.assertEqual(display(source), expected)

    def test_chinese_prose_can_touch_an_english_name_without_spaces(self):
        display = SurveyLabelFormatter(["使用BioASQ和GPT-4o-mini检索论文。"])
        self.assertEqual(display("基于CHATGPT和LLM的应用"), "基于ChatGPT和LLM的应用")
        self.assertEqual(display("基于BIOASQ和GPT-4O-MINI的检索"), "基于BioASQ和GPT-4o-mini的检索")
        self.assertEqual(display("用naïve和β-catenin评估TNFα"), "用naïve和β-catenin评估TNFα")

    def test_same_document_provides_unlisted_model_names_and_acronyms(self):
        display = SurveyLabelFormatter(iter([
            "DATASETS FOR RETRIEVAL",
            "We used BioASQ alongside ImageNet. The SQuAD dataset also includes evidence for MAPLE.",
            "Lower loss indicates a better fit.",
            "We fine-tuned GPT-4o-mini and RoBERTa-base on scRNA-seq data.",
            "We also used adhesive glue and evaluated GLUE.",
            "We study distillation, compare distillation methods and mention DIstillation once.",
        ]))
        self.assertEqual(display("BIOASQ AND IMAGENET FOR SQUAD"), "BioASQ and ImageNet for SQuAD")
        self.assertEqual(display("MAPLE AND LOSS"), "MAPLE and Loss")
        self.assertEqual(display("GPT-4O-MINI AND SCRNA-SEQ"), "GPT-4o-mini and scRNA-seq")
        self.assertEqual(display("assessment of glue"), "Assessment of Glue")
        self.assertEqual(display("xyz and FPGA"), "Xyz and FPGA")
        self.assertEqual(display("DistilBERT Knowledge Distillation"), "DistilBERT Knowledge Distillation")
        self.assertEqual(display("knowledge DIstillation"), "Knowledge Distillation")

    def test_abbreviated_survey_topic_preserves_authored_wording(self):
        for source, expected in [
            ("A systematic literature survey on Graph Parsing: Results", "Graph Parsing"),
            ("Language Models：A Comprehensive Survey", "Language Models"),
            ("ChatGPT: Architecture and Functionality", "ChatGPT: Architecture and Functionality"),
            ("A Survey", "A Survey"),
            ("幻觉检测与评估", "幻觉检测与评估"),
        ]:
            with self.subTest(source=source):
                self.assertEqual(survey_topic(source), expected)


if __name__ == "__main__":
    unittest.main()
