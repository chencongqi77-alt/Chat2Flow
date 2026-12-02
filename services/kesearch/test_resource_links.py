from unittest import TestCase

from resource_links import printed_resource_url


class PrintedResourceTest(TestCase):
    def test_websites_and_dataset_urls_preserve_the_printed_destination(self):
        self.assertEqual(printed_resource_url("[504] https://image-net.org/."), "https://image-net.org/")
        self.assertEqual(printed_resource_url(r'[483] “Reuters Corpus.” https://www.cs.umb.edu/\~a/data\_set/, 2007.'),
                         "https://www.cs.umb.edu/~a/data_set/")

    def test_article_mentions_and_broken_or_private_urls_are_not_sources(self):
        for entry in (
            'A. Author, “A Paper,” code at https://example.org/code.',
            'A. Author. 2020. My Study. https://github.com/group/implementation',
            '“Corpus.” http://example.org/article. html, 2004.',
            'https://example.org/ and https://example.net/',
            'https://u:p@example.org/', 'http://127.0.0.1/', 'http://staff.local/', 'file:///tmp/paper',
        ):
            with self.subTest(entry=entry):
                self.assertIsNone(printed_resource_url(entry))

    def test_citation_of_a_named_software_repository(self):
        url = "https://github.com/microsoft/semantic-kernel"
        self.assertEqual(printed_resource_url(f"[148] Microsoft Team. 2025. Semantic Kernel. {url} Accessed on Dec 2, 2025."), url)
